// parakeet-server: a small HTTP server around whisper.cpp's Parakeet runtime.
//
// whisper.cpp ships Parakeet only as a one-shot CLI, which reloads the model
// for every file. This keeps the model in memory and speaks the subset of
// whisper-server's protocol that the OpenWhispr shim uses:
//
//   GET  /            readiness probe
//   GET  /health      {"status":"ok"}
//   POST /inference   multipart: file (16 kHz mono WAV), response_format
//                     (json | text | verbose_json)
//
// Parakeet detects the spoken language itself and takes no prompt, so the
// `language` and `prompt` fields whisper-server accepts do not steer it. A
// requested language is only echoed back in verbose_json.

#include "common-whisper.h"
#include "parakeet.h"

#include "httplib.h"
#include "json.hpp"

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <functional>
#include <future>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using json = nlohmann::ordered_json;

namespace {

const int kSampleRate = 16000;

// The encoder attends over the whole clip at once, so memory grows with the
// square of its length. Longer recordings are cut at the quietest point found
// between kMinChunkSec and kMaxChunkSec and transcribed piece by piece.
const int kMaxChunkSec = 40;
const int kMinChunkSec = 25;

// Clips shorter than this cannot hold a word; skip the model entirely.
const int kMinSamples = kSampleRate / 10;

struct server_params {
    std::string model;
    std::string host = "127.0.0.1";
    int port = 8179;
    int n_threads = std::min(4, (int) std::thread::hardware_concurrency());
};

void print_usage(const char * prog) {
    fprintf(stderr,
            "usage: %s --model FILE [--host HOST] [--port N] [--threads N]\n", prog);
}

bool parse_args(int argc, char ** argv, server_params & params) {
    for (int i = 1; i < argc; i++) {
        const std::string arg = argv[i];
        const bool has_value = i + 1 < argc;
        if ((arg == "-m" || arg == "--model") && has_value) {
            params.model = argv[++i];
        } else if (arg == "--host" && has_value) {
            params.host = argv[++i];
        } else if (arg == "--port" && has_value) {
            params.port = std::atoi(argv[++i]);
        } else if ((arg == "-t" || arg == "--threads") && has_value) {
            params.n_threads = std::atoi(argv[++i]);
        } else {
            fprintf(stderr, "error: unknown or incomplete argument: %s\n", arg.c_str());
            return false;
        }
    }
    return !params.model.empty() && params.port > 0 && params.n_threads > 0;
}

std::string trim(const std::string & s) {
    const char * ws = " \t\r\n";
    const size_t begin = s.find_first_not_of(ws);
    if (begin == std::string::npos) {
        return "";
    }
    return s.substr(begin, s.find_last_not_of(ws) - begin + 1);
}

// Sample offsets that split the clip into chunks of at most kMaxChunkSec,
// each boundary placed in the quietest 200 ms of the allowed range so a cut
// lands in a pause instead of mid-word.
std::vector<size_t> chunk_boundaries(const std::vector<float> & pcm) {
    const size_t max_chunk = (size_t) kMaxChunkSec * kSampleRate;
    const size_t min_chunk = (size_t) kMinChunkSec * kSampleRate;
    const size_t window    = kSampleRate / 5;
    const size_t hop       = kSampleRate / 50;

    std::vector<size_t> bounds = {0};
    size_t start = 0;
    while (pcm.size() - start > max_chunk) {
        size_t best = start + max_chunk;
        double best_energy = -1.0;
        for (size_t pos = start + min_chunk; pos + window <= start + max_chunk; pos += hop) {
            double energy = 0.0;
            for (size_t i = pos; i < pos + window; i++) {
                energy += (double) pcm[i] * pcm[i];
            }
            if (best_energy < 0.0 || energy < best_energy) {
                best_energy = energy;
                best = pos + window / 2;
            }
        }
        bounds.push_back(best);
        start = best;
    }
    bounds.push_back(pcm.size());
    return bounds;
}

struct chunk_result {
    double start_sec;
    double end_sec;
    std::string text;
};

// Runs every transcription on one thread, in arrival order.
//
// httplib answers each connection on whichever of its pool threads is free.
// Computing there gave every pool thread its own set of OpenMP workers and its
// own allocator arena, each sized for the longest clip that thread had seen:
// measured over 20 minutes of dictation, a 4-thread engine grew to 33 threads
// and from 420 MB to 930 MB. One compute thread keeps one of each.
class inference_worker {
public:
    inference_worker() : thread_([this] { loop(); }) {}

    ~inference_worker() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            stopping_ = true;
        }
        wake_.notify_one();
        thread_.join();
    }

    // Blocks the calling HTTP thread until `job` has run on the compute thread.
    void run(std::function<void()> job) {
        std::packaged_task<void()> task(std::move(job));
        std::future<void> done = task.get_future();
        {
            std::lock_guard<std::mutex> lock(mutex_);
            jobs_.push_back(std::move(task));
        }
        wake_.notify_one();
        done.get();
    }

private:
    void loop() {
        for (;;) {
            std::packaged_task<void()> task;
            {
                std::unique_lock<std::mutex> lock(mutex_);
                wake_.wait(lock, [this] { return stopping_ || !jobs_.empty(); });
                if (jobs_.empty()) {
                    return;
                }
                task = std::move(jobs_.front());
                jobs_.pop_front();
            }
            task();
        }
    }

    std::mutex mutex_;
    std::condition_variable wake_;
    std::deque<std::packaged_task<void()>> jobs_;
    bool stopping_ = false;
    std::thread thread_;
};

void send_error(httplib::Response & res, int status, const std::string & message) {
    res.status = status;
    res.set_content(json{{"error", message}}.dump(), "application/json");
}

} // namespace

int main(int argc, char ** argv) {
    server_params params;
    if (!parse_args(argc, argv, params)) {
        print_usage(argv[0]);
        return 1;
    }

    struct parakeet_context_params ctx_params = parakeet_context_default_params();
    ctx_params.use_gpu = false;

    struct parakeet_context * ctx = parakeet_init_from_file_with_params(params.model.c_str(), ctx_params);
    if (ctx == nullptr) {
        fprintf(stderr, "error: failed to load Parakeet model from '%s'\n", params.model.c_str());
        return 1;
    }
    fprintf(stderr, "system_info: n_threads = %d / %d | %s\n",
            params.n_threads, (int) std::thread::hardware_concurrency(), parakeet_print_system_info());

    inference_worker worker;
    httplib::Server svr;
    // The pool only parses requests and waits; the compute thread does the work.
    svr.new_task_queue = [] { return new httplib::ThreadPool(4); };

    svr.set_default_headers({{"Server", "parakeet-server"}});

    svr.Get("/", [](const httplib::Request &, httplib::Response & res) {
        res.set_content("parakeet-server", "text/plain");
    });

    svr.Get("/health", [](const httplib::Request &, httplib::Response & res) {
        res.set_content("{\"status\":\"ok\"}", "application/json");
    });

    svr.Post("/inference", [&](const httplib::Request & req, httplib::Response & res) {
        if (!req.has_file("file")) {
            send_error(res, 400, "no 'file' field in the request");
            return;
        }
        const auto audio_file = req.get_file_value("file");

        const auto field = [&req](const char * name, const std::string & fallback) {
            return req.has_file(name) ? trim(req.get_file_value(name).content) : fallback;
        };
        const std::string response_format = field("response_format", "json");
        std::string language = field("language", "");
        if (language == "auto") {
            language.clear();
        }

        std::vector<float> pcm;
        std::vector<std::vector<float>> pcm_stereo;
        if (!read_audio_data(audio_file.content.data(), audio_file.content.size(), pcm, pcm_stereo, false)) {
            send_error(res, 400, "failed to read audio data");
            return;
        }

        const double duration_sec = (double) pcm.size() / kSampleRate;
        std::vector<chunk_result> chunks;

        // 0 while it worked, else the HTTP status to answer with.
        int failed = 0;
        long long elapsed_ms = 0;
        if ((int) pcm.size() >= kMinSamples) {
            worker.run([&] {
                // The client may have given up while this request waited its turn.
                if (req.is_connection_closed()) {
                    failed = 499;
                    return;
                }
                const auto t_start = std::chrono::steady_clock::now();
                const std::vector<size_t> bounds = chunk_boundaries(pcm);
                for (size_t c = 0; c + 1 < bounds.size(); c++) {
                    struct parakeet_full_params full_params = parakeet_full_default_params(PARAKEET_SAMPLING_GREEDY);
                    full_params.n_threads = params.n_threads;
                    // stop computing when the client has gone away
                    full_params.abort_callback = [](void * user_data) {
                        return static_cast<const httplib::Request *>(user_data)->is_connection_closed();
                    };
                    full_params.abort_callback_user_data = (void *) &req;

                    const size_t n_samples = bounds[c + 1] - bounds[c];
                    if (parakeet_full(ctx, full_params, pcm.data() + bounds[c], (int) n_samples) != 0) {
                        failed = req.is_connection_closed() ? 499 : 500;
                        return;
                    }

                    std::string text;
                    const int n_segments = parakeet_full_n_segments(ctx);
                    for (int i = 0; i < n_segments; i++) {
                        const std::string segment = trim(parakeet_full_get_segment_text(ctx, i));
                        if (segment.empty()) {
                            continue;
                        }
                        if (!text.empty()) {
                            text += " ";
                        }
                        text += segment;
                    }
                    if (!text.empty()) {
                        chunks.push_back({(double) bounds[c] / kSampleRate, (double) bounds[c + 1] / kSampleRate, text});
                    }
                }
                elapsed_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                        std::chrono::steady_clock::now() - t_start).count();
            });
        }
        if (failed == 499) {
            fprintf(stderr, "client disconnected, aborted processing\n");
            send_error(res, 499, "client disconnected");
            return;
        }
        if (failed != 0) {
            send_error(res, failed, "failed to process audio");
            return;
        }

        std::string text;
        for (const auto & chunk : chunks) {
            if (!text.empty()) {
                text += " ";
            }
            text += chunk.text;
        }
        fprintf(stderr, "transcribed %.1f s of audio in %lld ms\n", duration_sec, (long long) elapsed_ms);

        const auto dump = [](const json & j) {
            return j.dump(-1, ' ', false, json::error_handler_t::replace);
        };

        if (response_format == "text") {
            res.set_content(text, "text/plain; charset=utf-8");
        } else if (response_format == "verbose_json") {
            json segments = json::array();
            for (size_t i = 0; i < chunks.size(); i++) {
                segments.push_back({
                    {"id", (int) i},
                    {"start", chunks[i].start_sec},
                    {"end", chunks[i].end_sec},
                    {"text", chunks[i].text},
                });
            }
            res.set_content(dump({
                {"task", "transcribe"},
                {"language", language},
                {"duration", duration_sec},
                {"text", text},
                {"segments", segments},
            }), "application/json");
        } else {
            res.set_content(dump({{"text", text}}), "application/json");
        }
    });

    svr.set_exception_handler([](const httplib::Request &, httplib::Response & res, std::exception_ptr ep) {
        std::string message = "unknown error";
        try {
            std::rethrow_exception(ep);
        } catch (const std::exception & e) {
            message = e.what();
        } catch (...) {
        }
        send_error(res, 500, message);
    });

    svr.set_read_timeout(600);
    svr.set_write_timeout(600);
    svr.set_payload_max_length(200 * 1024 * 1024);

    if (!svr.bind_to_port(params.host, params.port)) {
        fprintf(stderr, "error: couldn't bind to %s:%d\n", params.host.c_str(), params.port);
        parakeet_free(ctx);
        return 1;
    }
    fprintf(stderr, "parakeet-server listening at http://%s:%d\n", params.host.c_str(), params.port);

    svr.listen_after_bind();

    parakeet_free(ctx);
    return 0;
}
