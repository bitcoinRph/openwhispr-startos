// A second set of held-out spoken edits, written without sight of the
// implementation and phrased differently from edit-cases.mjs and
// edit-cases-heldout.mjs. Same shape: the instruction is what the speech
// engine hands over (capitalised, usually with a full stop, sometimes
// misheard, sometimes with numbers as digits).
//
// mode 'cursor':   the whole text is `before` + `after`, cursor in between;
//                  the answer is the whole edited text.
// mode 'selected': the answer replaces `selected` only.
// `want` is the exact answer, or a list of acceptable ones. `check` is used
// where many answers are right. `needsModel` marks the instructions no fixed
// rule can carry out.

const msg =
  'Just left the dentist and my face is still numb. Can you grab the kids from football at half four? I owe you one.'

const offer =
  'Hi Fiona,\n\nThanks for coming in on Tuesday. We were all impressed with your portfolio and would like to offer you the role of junior designer. The salary is 31,500 pounds a year with 25 days of holiday. Your first day would be the 6th of January.\n\nPlease reply by the end of the week so we can get the paperwork ready.\n\nBest wishes,\nGraham Whitlock'

const todo =
  'To do: renew the car insurance, book the vet for Biscuit, post the birthday card to Auntie Jean, defrost the freezer, return the library books'

const bbq = 'For the barbecue: burgers, hot dog buns, coleslaw, charcoal, paper plates, ketchup'

const cheque =
  'Send the cheque to Mrs Pemberton, 17 Orchard Close, Harrogate, HG2 8LP. She needs it before the 30th.'

const hall =
  'The hall is booked from 2 pm to 6 pm on Saturday the 14th. It costs 85 dollars plus a 50 dollar deposit. The bouncy castle people arrive at 1:30.'

const gathering = 'Mum is bringing the salad. Dad is bringing the drinks. Gran is bringing the pudding.'

// 150+ words, one paragraph
const sitter =
  'Thanks so much for looking after the house while we are away. The spare key is with Mrs Doyle at number nine. The heating comes on by itself at six in the morning, so please leave the thermostat alone. Water the plants in the kitchen every other day, but the orchid in the hallway only needs a splash once a week. The bins go out on Tuesday night. The window cleaner comes once a fortnight and has already been paid. Mabel gets one scoop of dry food in the morning and half a tin in the evening. She will try to convince you that she has not been fed, so do not believe her. The wifi password is on the fridge. If the smoke alarm starts beeping, there are spare batteries in the drawer under the kettle. Help yourself to anything in the freezer. We land back at Gatwick on the 22nd at about nine in the evening, so we should be home before midnight. Call Declan if there is a real emergency.'

// 150+ words, several paragraphs
const club =
  'Hello everyone,\n\nA few notes before the new season starts. Training moves to Wednesday evenings from the 3rd of September, half past six until eight, on the top pitch. Subs are 40 pounds for the term and can be paid in cash or by bank transfer. Please do not send children without shin pads, because they will not be allowed to play.\n\nWe still need two parents to help with the under nines on Saturday mornings. You do not need any coaching experience, just patience and a warm coat. Speak to Colin if you are interested.\n\nThe first home match is against Ashby Rovers on the 13th. Kick off is at ten, so players should arrive by quarter past nine. Oranges at half time are provided by the Patel family this week. We also need someone to wash the kit afterwards.\n\nFinally, the summer raffle raised 312 pounds, which will pay for new goal nets. Thank you to everybody who bought a ticket.\n\nSee you on the touchline,\nMaureen'

const angry =
  'This is the third time the bins have not been collected. It is a disgrace and I am sick of ringing you people.'

const leak =
  'hiya, the shower is leaking again and theres water coming thru the ceiling, can u get someone round asap'

const wordy =
  'So basically what I wanted to say, if it is okay with you, is that I was wondering whether there might be any chance at all that you could possibly water my tomato plants for me while I am away on holiday next week.'

const c = (id, before, after, instruction, want, extra = {}) => ({
  id,
  mode: 'cursor',
  before,
  after,
  instruction,
  want,
  ...extra,
})
const s = (id, before, selected, after, instruction, want, extra = {}) => ({
  id,
  mode: 'selected',
  before,
  selected,
  after,
  instruction,
  want,
  ...extra,
})

// Puts the cursor just in front of `marker`.
const at = (text, marker) => {
  const i = text.indexOf(marker)
  return [text.slice(0, i), text.slice(i)]
}

export const cases = [
  // --- one word or phrase for another, the way people actually ask ---
  c('where-it-says', hall, '', 'Where it says bouncy castle, put face painting.', hall.replace('bouncy castle', 'face painting')),
  c('rather-than', msg, '', 'Say rugby rather than football.', msg.replace('football', 'rugby')),
  c('needs-to-say', cheque, '', 'Mrs Pemberton is wrong, it needs to say Mrs Pendleton.', cheque.replace('Pemberton', 'Pendleton')),
  // long text, cursor just behind the sentence that is meant
  c('long-mid-not-its', ...at(sitter, ' The heating'), "Hang on, it's not number nine, it's number eleven.", sitter.replace('number nine', 'number eleven')),
  // three "bringing"s; the cursor sits right behind the one that is meant
  c('mid-ought-to-be', ...at(gathering, ' the drinks'), 'Bringing ought to be buying.', gathering.replace('Dad is bringing', 'Dad is buying')),

  // --- the speech engine misheard a word; the user names the right one ---
  c('wanted-piece', 'Could you bring me a peace of the lemon cake? I will pay you back.', '', 'Wrong word, I wanted piece.', 'Could you bring me a piece of the lemon cake? I will pay you back.'),
  c('terse-not-bare', 'We saw a grizzly bare from the car window. The kids were thrilled.', '', 'Not bare, bear.', 'We saw a grizzly bear from the car window. The kids were thrilled.'),
  c('mid-spelt-stephen', ...at('Ask Steven to bring the ladder back. He has had it since March.', ' He has'), 'His name is spelt Stephen.', 'Ask Stephen to bring the ladder back. He has had it since March.'),
  c('word-is-accept', 'Please except my apologies for the late reply.', '', 'It misheard me, the word is accept.', 'Please accept my apologies for the late reply.'),

  // --- just saying it again, correctly (no command words at all) ---
  c('again-question', msg, '', 'Can you grab the kids from football at quarter to five?', msg.replace('at half four?', 'at quarter to five?')),
  // a clause from the middle of a sentence: it loses the capital and the full stop
  c('again-clause-money', hall, '', 'Plus a 40 dollar deposit.', hall.replace('plus a 50 dollar deposit', 'plus a 40 dollar deposit')),
  // the text spells numbers out, the speech engine hands over digits
  c('again-digits', 'The recipe makes twelve muffins. Bake them for twenty minutes.', '', 'Bake them for 25 minutes.', [
    'The recipe makes twelve muffins. Bake them for twenty-five minutes.',
    'The recipe makes twelve muffins. Bake them for 25 minutes.',
    'The recipe makes twelve muffins. Bake them for twenty five minutes.',
  ]),
  c('again-house-number', cheque, '', '19 Orchard Close.', cheque.replace('17 Orchard Close', '19 Orchard Close')),
  // an item in the middle of a list: lower case, no full stop
  c('again-todo-item', todo, '', 'Post the birthday card to Uncle Jim.', todo.replace('post the birthday card to Auntie Jean', 'post the birthday card to Uncle Jim')),
  c('again-long', sitter, '', 'Mabel gets two scoops of dry food in the morning and half a tin in the evening.', sitter.replace('one scoop of', 'two scoops of')),
  c('again-multi-para', club, '', 'Kick off is at eleven, so players should arrive by quarter past ten.', club.replace('Kick off is at ten, so players should arrive by quarter past nine.', 'Kick off is at eleven, so players should arrive by quarter past ten.')),
  c('again-mid-email', ...at(offer, '\n\nPlease reply'), 'Your first day would be the 13th of January.', offer.replace('the 6th of January', 'the 13th of January')),
  c('again-meet', 'Sorry about earlier. I will meat you outside the library at noon.', '', 'I will meet you outside the library at noon.', 'Sorry about earlier. I will meet you outside the library at noon.'),
  // the correction is one extra word
  c('again-added-word', 'The boiler man is coming on Thursday. Someone needs to be in.', '', 'The boiler man is coming on Thursday morning.', 'The boiler man is coming on Thursday morning. Someone needs to be in.'),

  // --- taking things out ---
  c('mid-lose-word', ...at(msg, ' Can you grab'), 'Lose the word still.', msg.replace(' still', '')),
  c('chop-last-two', 'See you at the allotment at ten sharp I think', '', 'Chop off the last two words.', 'See you at the allotment at ten sharp'),
  c('bit-that-says', sitter, '', "I don't want the bit that says help yourself to anything in the freezer.", sitter.replace(' Help yourself to anything in the freezer.', '')),
  // the first item of a list goes, together with its comma
  c('strike-first-item', bbq, '', 'Strike burgers.', bbq.replace('burgers, ', '')),
  c('scrap-paragraph', club, '', 'Scrap the paragraph about the raffle.', club.replace('\n\nFinally, the summer raffle raised 312 pounds, which will pay for new goal nets. Thank you to everybody who bought a ticket.', '')),
  // the comma in front of the phrase goes with it
  c('cut-aside', 'Thanks for the lift, by the way. I left my umbrella in your car.', '', 'Cut by the way.', 'Thanks for the lift. I left my umbrella in your car.'),

  // --- capital letters ---
  c('place-name-capitals', 'We are flying to new zealand in February to see my cousins.', '', 'New zealand should start with capital letters.', 'We are flying to New Zealand in February to see my cousins.'),
  c('block-capitals', 'Parking is strictly forbidden in front of the garage doors.', '', 'Strictly forbidden wants to be in block capitals.', 'Parking is STRICTLY FORBIDDEN in front of the garage doors.'),
  c('no-capital', 'The Meeting is in the church hall on Elm Street.', '', "Meeting doesn't need a capital.", 'The meeting is in the church hall on Elm Street.'),
  c('capital-at-beginning', 'thanks for having us, we had a lovely time.', '', 'It needs a capital at the beginning.', 'Thanks for having us, we had a lovely time.'),

  // --- putting words in ---
  // the old first word is no longer first, so it loses its capital
  c('start-with-please', 'Remember to lock the back gate.', '', 'Start it with please.', 'Please remember to lock the back gate.'),
  c('pop-in-after', cheque, '', 'Pop the word urgently in after needs it.', cheque.replace('needs it', 'needs it urgently')),
  c('list-on-the-end', todo, '', 'Stick water the tomatoes on the end of the list.', todo + ', water the tomatoes'),
  c('between-words', 'The table is booked for eight people at The Anchor.', '', 'Between eight and people I want the word hungry.', 'The table is booked for eight hungry people at The Anchor.'),
  c('mid-right-here', 'The dog needs walking', ' before you leave for work.', 'Right here, put twice.', 'The dog needs walking twice before you leave for work.'),

  // --- punctuation ---
  c('question-not-full-stop', 'What time does the chemist shut on Sundays.', '', 'That needs a question mark, not a full stop.', 'What time does the chemist shut on Sundays?'),
  c('brackets-round', 'Bring ID passport or driving licence to the collection desk.', '', 'Put brackets round passport or driving licence.', 'Bring ID (passport or driving licence) to the collection desk.'),
  c('no-comma', 'I spoke to the builder, and he can start next month.', '', 'No comma after builder.', 'I spoke to the builder and he can start next month.'),
  c('apostrophe-its', 'Its been a long week but the garden looks great.', '', 'Put an apostrophe in its.', "It's been a long week but the garden looks great."),

  // --- a selection: mostly the new wording is simply spoken ---
  // "I" keeps its capital in the middle of a sentence
  s('pick-i-think', 'Honestly, ', 'we reckon', ' it will rain all weekend.', 'I think.', 'I think'),
  // the selection opens a sentence and a comma follows: capital stays, full stop goes
  s('pick-sentence-start', 'See you there. ', 'Bring a coat', ', it gets cold by the river.', 'Wrap up warm.', 'Wrap up warm'),
  s('pick-pounds', 'The plumber quoted ', '£180', ' for the new tap.', '£210.', '£210'),
  s('pick-question', '', 'Can we move lunch to one?', ' I have a dentist appointment at twelve.', 'Could we push lunch back to half one?', 'Could we push lunch back to half one?'),
  // a title and a name keep their capitals in the middle of a sentence
  s('pick-title-name', 'Can you ask ', 'the neighbours', ' to take the parcel in?', 'Mrs Abbott next door.', 'Mrs Abbott next door'),
  s('pick-just-say', 'The party starts ', 'at around seven or so', ' at our house.', 'Just say at seven.', 'at seven'),
  s('pick-small-letters', 'Reminder: ', 'PAY THE WINDOW CLEANER', ' before Friday.', 'Small letters, please.', 'pay the window cleaner'),

  // --- instructions only a language model can carry out ---
  c('less-cross', angry, '', 'Can you make me sound a bit less cross?', null, {
    needsModel: true,
    check: (out) =>
      out !== angry &&
      out.length > 30 &&
      out.length < 340 &&
      /\bbins?\b|collect|rubbish|waste/i.test(out) &&
      !/disgrace|sick of|you people/i.test(out),
  }),
  c('proper-landlord', leak, '', "It's going to my landlord, so make it sound proper.", null, {
    needsModel: true,
    check: (out) =>
      out.length > 40 &&
      out.length < 420 &&
      !/hiya|\bu\b|thru|\btheres\b/i.test(out) &&
      /shower/i.test(out) &&
      /ceiling/i.test(out),
  }),
  c('sort-grammar', 'Yesterday we was waiting near an hour for the bus and it never come.', '', 'Sort the grammar out.', null, {
    needsModel: true,
    check: (out) =>
      out.length < 120 &&
      /\bwe (were waiting|had been waiting|waited)\b/i.test(out) &&
      /\bhour\b/i.test(out) &&
      /\b(never|did not|didn['’]t) (came|come|arrived?|turn(ed)? up|show(ed)? up)\b/i.test(out) &&
      !/never come\b/i.test(out),
  }),
  c('trim-down', wordy, '', 'That is far too wordy, trim it right down.', null, {
    needsModel: true,
    check: (out) => out.length > 15 && out.length < 130 && /water/i.test(out) && /tomato|plants/i.test(out),
  }),
  c('into-italian', 'Happy birthday! See you on Saturday.', '', 'Put this into Italian.', null, {
    needsModel: true,
    check: (out) => /buon compleanno|tanti auguri/i.test(out) && /sabato/i.test(out) && out.length < 90,
  }),
  s('pick-german', '', 'Where is the nearest pharmacy?', '', 'Say that in German.', null, {
    needsModel: true,
    check: (out) => /apotheke/i.test(out) && out.length < 70,
  }),
  c('day-after', hall, '', 'Turns out it is the day after, so fix the date.', hall.replace('Saturday the 14th', 'Sunday the 15th'), { needsModel: true }),
  c('halve-recipe', 'Use 200 g of flour, 100 g of butter and 4 eggs.', '', "I'm only making half, so halve everything.", 'Use 100 g of flour, 50 g of butter and 2 eggs.', { needsModel: true }),
  c('past-tense', 'I walk to the shop, buy some bread and come straight home.', '', 'Put that in the past tense.', 'I walked to the shop, bought some bread and came straight home.', { needsModel: true }),
  c('been-to-library', todo, '', "I've already been to the library, so that one can go.", todo.replace(', return the library books', ''), { needsModel: true }),
  c('alphabetical', bbq, '', 'Put the list in alphabetical order.', 'For the barbecue: burgers, charcoal, coleslaw, hot dog buns, ketchup, paper plates', { needsModel: true }),
  c('long-bins-later', sitter, '', 'The bins now go out a day later than that.', sitter.replace('Tuesday night', 'Wednesday night'), { needsModel: true }),
  c('pound-signs', 'Tickets are 12 pounds for adults and 6 pounds for children.', '', 'Write the prices with pound signs.', 'Tickets are £12 for adults and £6 for children.', { needsModel: true }),
  c('into-question', 'You can come on Sunday.', '', 'Make it a question, I am asking, not telling.', ['Can you come on Sunday?', 'Could you come on Sunday?'], { needsModel: true }),
  s('pick-in-words', 'We have been married for ', '38', ' years.', 'Write the number out in words.', ['thirty-eight', 'thirty eight'], { needsModel: true }),
]
