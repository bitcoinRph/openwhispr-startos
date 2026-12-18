// Fourth held-out set of spoken edits. Written without sight of the
// implementation (nothing under server/shim/ was read, nor the other held-out
// sets, nor the unit tests); only edit-cases.mjs was consulted, for the shape
// of a case and for how answers are judged. The texts and the phrasings are
// new. Do not tune the editor against this file: its score is only honest
// while the cases stay unseen.
//
// mode 'cursor':   the whole text is `before` + `after`, cursor in between;
//                  the answer is the whole edited text.
// mode 'selected': the answer replaces `selected` only.
// `want` is the exact answer, or a list of acceptable ones. `needsModel` cases
// have `want: null` and a `check` that accepts any reasonable answer and
// rejects the unchanged text.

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

// Splits a text at a marker: the cursor sits just before the marker.
const at = (text, marker) => {
  const i = text.indexOf(marker)
  return [text.slice(0, i), text.slice(i)]
}

const norm = (t) => t.replace(/\s+/g, ' ').trim()

// --- texts ---

// A teenager to a friend.
const party =
  "Omg are you coming to Jess's party on Saturday? Its at her dads house and we need to be there by 8. Bring your speaker."

// A builder's quote.
const fence =
  'Morning Mr Patel, quote for the back fence as discussed. Twelve panels at 45 pounds each, eight posts and two bags of postcrete. Labour is two days. I can start on the 14th if the weather holds.'

// A nurse's handover note.
const handover =
  'Bed 4, Mrs Okafor, admitted last night with chest pain. Obs stable, bloods sent at 6. She is nil by mouth until the scan. Daughter is coming in at two and wants to speak to the doctor.'

// A grandparent to a grandchild.
const gran =
  "Dear Oliver, thank you for the lovely birthday card. Grandad and I are coming down on the 10 o'clock train on Sunday. Could you ask your mum to meet us at the station? We will bring the apple cake you like."

// A comma list.
const camping =
  'For the trip we need a tent, two sleeping bags, a torch, matches, sunscreen and a first aid kit.'

// A shop owner's order, one item per line.
const order =
  'Order for Thursday:\n20 sourdough loaves\n12 trays of eggs\n6 crates of oat milk\n40 croissants\n3 boxes of napkins'

const delivery =
  'Please deliver to 27 Harcourt Road, flat 3, Leeds LS6 2QP. Ring the bottom bell and leave it with the neighbour if I am out.'

// A parent to a football coach.
const coach =
  "Hi coach, Maya can't make training on Wednesday because she has a dentist appointment at 4:30. She will be at the match on Saturday."

// A traveller, not a native speaker.
const trip =
  'Our flight lands at 6:45 in the evening at terminal 2. We have booked the Harbour View hotel for three nights. Can you pick us up or should we take a taxi?'

// A solicitor's letter: several paragraphs, about 160 words.
const letter =
  "Dear Mrs Whitcombe,\n\nThank you for your call on Monday. I am writing to confirm where we are with the purchase of 14 Orchard Lane.\n\nThe seller's solicitors have now answered all of our enquiries, and the search results came back clear. The mortgage offer from your bank arrived this morning and is valid for six months. We are aiming to exchange contracts on the 14th of March, with completion on the 21st of March. I do not expect any further delays.\n\nBefore exchange I will need three things from you. First, the signed contract, which I posted to you last week. Second, the deposit of 23,500 pounds, which must reach our client account by the 12th of March. Third, proof of buildings insurance starting from the day of exchange.\n\nPlease call my assistant Daniel on 020 7946 0153 if anything is unclear. He is in the office from nine to five every weekday.\n\nKind regards,\nHelen Marsh"

// A student's message to a project group: one paragraph, about 165 words.
const plan =
  'Hi everyone, here is the plan for the group project. We will meet every Tuesday at four in the library, in the small study room on the second floor. Amira is going to write the introduction and collect the sources, because she has already read most of the articles. Jonas will build the slides and make the charts from the survey data. I will write the main part about the results and put everything together at the end. Please upload your drafts to the shared folder by Sunday night so that we can read them before the Tuesday meeting. If you are stuck, post a message in the group chat instead of waiting, because we only have three weeks left. The presentation is on the 5th of December at half past ten, and each of us has to speak for about five minutes. Professor Lindqvist said the slides must not have more than twelve pages. Let me know if something does not work for you.'

const chores =
  'The bins go out on Wednesday night. Please water the tomatoes every other day. The spare keys are with Mrs Doyle at number 9.'

const closed =
  'Hello, I just wanted to let all of our lovely customers know that unfortunately, due to circumstances beyond our control, the shop is going to be closed this coming Saturday because the electricity company is doing some work on the street, but we will be open again as normal on Monday morning at 9.'

export const cases = [
  // --- one thing for another ---
  c('rep-not-saturday', party, '', "Wait no it's Friday not Saturday.", party.replace('Saturday', 'Friday')),
  // The text spells the number out, the engine wrote digits.
  c('rep-swap-digits', ...at(handover, ' She is nil'), 'Swap 2 for half past 3.', [
    handover.replace('at two', 'at half past three'),
    handover.replace('at two', 'at half past 3'),
  ]),
  // Three dates in March in the letter; only one is the 21st.
  c('rep-should-read', letter, '', '21st of March should read 28th of March.', letter.replace('21st of March', '28th of March')),
  c('rep-every-tuesday', plan, '', 'Wherever I said Tuesday it should be Thursday.', plan.replaceAll('Tuesday', 'Thursday')),
  c('rep-oops-nights', trip, '', "Oops, three nights is wrong, it's four.", trip.replace('three nights', 'four nights')),
  // A German speaker: "replace through".
  c('rep-exchange-through', trip, '', 'Please exchange the word taxi through the word bus.', trip.replace('a taxi', 'a bus')),

  // --- misheard: only the right word is said ---
  c('mis-weather', 'I can start on the 14th if the whether holds.', '', 'No, weather, the rainy kind.', 'I can start on the 14th if the weather holds.'),
  c('mis-sean', 'Tell Shawn the keys are under the blue flowerpot.', '', 'His name is spelled S E A N.', 'Tell Sean the keys are under the blue flowerpot.'),
  c('mis-there', 'Put the boxes over their by the window and I will sort them later.', '', 'There, as in over there.', 'Put the boxes over there by the window and I will sort them later.'),
  c('mis-pain', 'She has been complaining of pane in her left knee since Tuesday.', '', 'Pain.', 'She has been complaining of pain in her left knee since Tuesday.'),
  c('mis-ice-cream', 'We had a lovely time at the beach, the kids loved the I scream van.', '', 'Ice cream van.', 'We had a lovely time at the beach, the kids loved the ice cream van.'),

  // --- said again with a word or two different ---
  c('re-nil-by-mouth', handover, '', 'She is nil by mouth until the operation.', handover.replace('until the scan.', 'until the operation.')),
  // A clause from the middle of a sentence up to its full stop.
  c(
    're-clause-train',
    gran,
    '',
    "Coming up on the 10 o'clock train on Saturday.",
    gran.replace("coming down on the 10 o'clock train on Sunday", "coming up on the 10 o'clock train on Saturday"),
  ),
  // A fragment from the middle: no capital, no full stop in the result.
  c('re-fragment-thursday', coach, '', "Can't make training on Thursday.", coach.replace('training on Wednesday', 'training on Thursday')),
  c('re-no-stop', 'running late, save me a seat near the front', '', 'Save me a seat near the back.', 'running late, save me a seat near the back'),
  c('re-office-hours', letter, '', 'He is in the office from 9 to 4 every weekday.', [
    letter.replace('nine to five', 'nine to four'),
    letter.replace('nine to five', '9 to 4'),
  ]),

  // --- delete ---
  c('del-word-bottom', delivery, '', 'Please delete me the word bottom.', delivery.replace('bottom ', '')),
  c(
    'del-mortgage-sentence',
    letter,
    '',
    'Take out the sentence about the mortgage offer.',
    letter.replace('The mortgage offer from your bank arrived this morning and is valid for six months. ', ''),
  ),
  c('del-list-matches', ...at(camping, ' sunscreen'), "Oh wait, we don't need matches, take them off.", camping.replace(' matches,', '')),
  c('del-line-oat-milk', order, '', 'Cross off the oat milk.', order.replace('6 crates of oat milk\n', '')),
  c(
    'del-last-two',
    "See you at the gym at seven, don't forget your towel this time",
    '',
    'Get rid of the last 2 words.',
    "See you at the gym at seven, don't forget your towel",
  ),
  // The comma in front of the clause goes with it.
  c(
    'del-because-clause',
    plan,
    '',
    'The part that says because she has already read most of the articles can go.',
    plan.replace(', because she has already read most of the articles', ''),
  ),

  // --- capital letters ---
  c('cap-omg', '', party, 'Put omg in all caps.', party.replace('Omg', 'OMG')),
  c('cap-maureen', 'tell auntie maureen we will ring her after lunch', '', 'Maureen needs a capital M.', 'tell auntie Maureen we will ring her after lunch'),
  c(
    'cap-noon-lower',
    'The coach leaves at NOON sharp, do not be late.',
    '',
    "Where it says noon, it doesn't need to be in capitals.",
    'The coach leaves at noon sharp, do not be late.',
  ),
  c('cap-all-upper', 'back in 10 minutes', '', 'All of it in capital letters.', 'BACK IN 10 MINUTES'),

  // --- insert ---
  c(
    'ins-cursor-prescription',
    'Can you pick up ',
    'from the chemist on your way home?',
    'Insert my prescription here.',
    'Can you pick up my prescription from the chemist on your way home?',
  ),
  // Cursor between two sentences of the letter.
  c(
    'ins-cursor-sentence',
    ...at(letter, ' Second, the deposit'),
    'New sentence here, please sign every page.',
    letter.replace('last week. Second', 'last week. Please sign every page. Second'),
  ),
  c('ins-start-please', 'Leave the parcel behind the green bin.', '', 'Add please to the beginning.', 'Please leave the parcel behind the green bin.'),
  c('ins-end-time', 'The plumber is coming on Thursday', '', 'Stick between 9 and 11 on the end.', 'The plumber is coming on Thursday between 9 and 11'),
  c('ins-after-fence', fence, '', 'Right so after fence add and gate.', fence.replace('back fence', 'back fence and gate')),

  // --- punctuation ---
  c('punc-comma-rains', 'If it rains we will move the barbecue indoors.', '', 'Um, can I get a comma after rains.', 'If it rains, we will move the barbecue indoors.'),
  c(
    'punc-exclaim-dad',
    'Happy birthday Dad. Hope you have a great day.',
    '',
    'Exclamation mark after Dad instead of the full stop.',
    'Happy birthday Dad! Hope you have a great day.',
  ),
  c(
    'punc-colon-pack',
    'Things to pack passport, charger, swimming trunks and the blue folder.',
    '',
    'It needs a colon after pack.',
    'Things to pack: passport, charger, swimming trunks and the blue folder.',
  ),
  c('punc-apostrophe-dads', party, '', 'Dads should have an apostrophe.', [party.replace('dads', "dad's"), party.replace('dads', 'dad\u2019s')]),
  c('punc-period-end', "I'll be there in ten minutes", '', 'Put a period at the end.', "I'll be there in ten minutes."),

  // --- a selection: the answer is the replacement only ---
  s('sel-price', 'Twelve panels at ', '45 pounds', ' each.', '50 pounds.', '50 pounds'),
  s('sel-phrase-lunch', "I'll come round ", 'after the school run', ' if that suits.', 'Straight after lunch.', 'straight after lunch'),
  s(
    'sel-sentence-van',
    'Hi Tom. ',
    'The van is booked for Friday.',
    ' Can you help me load it?',
    'The van is booked for Saturday morning.',
    'The van is booked for Saturday morning.',
  ),
  // Starts a sentence but does not end it: capital stays, no full stop.
  s('sel-sentence-start', '', 'Tomorrow', ' I am working from home.', 'On Thursday.', 'On Thursday'),
  s('sel-all-caps', 'The label says ', 'do not open', ' until Christmas.', 'All caps please.', 'DO NOT OPEN'),
  s('sel-swap-ham', 'Can you make ', 'cheese and tomato sandwiches', ' for the picnic?', 'Swap the cheese for ham.', 'ham and tomato sandwiches'),
  s('sel-drop-very', 'That was ', 'very kind of you', ', thank you.', 'Drop the very.', 'kind of you'),
  s('sel-too', 'I ate ', 'to', ' much cake at the party.', "Too with 2 O's.", 'too'),
  s('sel-title-case', 'We ordered the cake from ', 'the old mill bakery', ' in town.', 'Capital letter on each word.', 'The Old Mill Bakery'),

  // --- instructions that need judgement ---
  c('nm-teacher-formal', 'hey sir i cant come to class tmrw cos im sick, can u send the homework', '', "Make this sound proper, it's for my teacher.", null, {
    needsModel: true,
    check: (out) =>
      out.length > 30 && out.length < 300 && !/\b(u|tmrw|cos|im|hey|cant)\b/i.test(out) && /homework/i.test(out) && /sick|ill|unwell/i.test(out),
  }),
  c('nm-shorten-shop', closed, '', 'Way too long, boil it down.', null, {
    needsModel: true,
    check: (out) => out.length >= 20 && out.length <= 150 && /saturday/i.test(out) && /closed|shut/i.test(out),
  }),
  c('nm-grammar-esl', 'Yesterday I have went to the doctor and he say I must to rest for three days.', '', 'Please correct my English.', null, {
    needsModel: true,
    check: (out) =>
      /\bwent\b/i.test(out) &&
      !/have went/i.test(out) &&
      /\b(said|told)\b/i.test(out) &&
      !/must to/i.test(out) &&
      /(three|3) days/i.test(out) &&
      /doctor/i.test(out) &&
      out.length < 110,
  }),
  c('nm-translate-french', 'Where is the nearest pharmacy?', '', 'Say this in French.', null, {
    needsModel: true,
    check: (out) => /pharmacie/i.test(out) && !/where is/i.test(out) && out.length < 60,
  }),
  c('nm-list-lines', camping, '', 'Put each thing on its own line.', null, {
    needsModel: true,
    check: (out) => {
      const lines = out
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
      return (
        lines.length >= 6 &&
        lines.length <= 8 &&
        ['tent', 'sleeping bags', 'torch', 'matches', 'sunscreen', 'first aid kit'].every(
          (item) => lines.filter((l) => l.toLowerCase().includes(item)).length === 1,
        )
      )
    },
  }),
  c('nm-summarise-letter', letter, '', 'Sum this up in a couple of lines for my husband.', null, {
    needsModel: true,
    check: (out) =>
      out.length >= 40 && out.length <= 450 && /march/i.test(out) && /deposit|contract|insurance|exchange|complet/i.test(out),
  }),
  c('nm-reorder-keys', ...at(chores, ' Please water'), 'Put the bit about the keys first.', null, {
    needsModel: true,
    check: (out) => {
      const keys = out.search(/keys/i)
      const bins = out.search(/bins/i)
      const tomatoes = out.search(/tomatoes/i)
      return (
        keys >= 0 &&
        bins > keys &&
        tomatoes > keys &&
        /Doyle/.test(out) &&
        /number 9/i.test(out) &&
        /Wednesday/i.test(out) &&
        /every other day/i.test(out) &&
        out.length < chores.length + 30
      )
    },
  }),
  c(
    'nm-gentler-dog',
    'Your dog barks all day and it is driving everyone mad. Sort it out or I will report you to the council.',
    '',
    "Say it more gently, he's a neighbour after all.",
    null,
    {
      needsModel: true,
      check: (out) =>
        /dog/i.test(out) && /bark/i.test(out) && !/driving everyone mad/i.test(out) && !/sort it out/i.test(out) && out.length > 30 && out.length < 400,
    },
  ),
  // The only time in the text is "by 8".
  c('nm-hour-later', party, '', "Everything's an hour later now.", null, {
    needsModel: true,
    check: (out) =>
      /\b(9|nine)\b/i.test(out) && !/\bby 8\b/.test(out) && /Saturday/.test(out) && /speaker/i.test(out) && Math.abs(out.length - party.length) < 30,
  }),
  c('nm-sort-a-to-z', 'bananas\nmilk\napples\nrice\neggs', '', 'Can you put these in A to Z order.', null, {
    needsModel: true,
    check: (out) =>
      out
        .split(/[\n,]/)
        .map((l) =>
          l
            .replace(/^[\s\-•*\d.)]+/, '')
            .replace(/[.\s]+$/, '')
            .toLowerCase(),
        )
        .filter(Boolean)
        .join(',') === 'apples,bananas,eggs,milk,rice',
  }),
  s('nm-sel-soften-invoice', 'Hi Karen, ', 'your invoice is overdue. Pay now.', ' Thanks, Imran', 'Soften this a bit.', null, {
    needsModel: true,
    check: (out) =>
      /invoice|payment|pay/i.test(out) && !/pay now/i.test(out) && !/imran|karen/i.test(out) && out.length > 15 && out.length < 220,
  }),
  s('nm-sel-german', '', 'Thank you very much for your help.', '', 'In German please.', null, {
    needsModel: true,
    check: (out) => /dank/i.test(out) && !/thank you/i.test(out) && out.length < 80,
  }),
  // Only line breaks may change.
  c('nm-paragraphs', plan, '', "Split this into paragraphs, it's a wall of text.", null, {
    needsModel: true,
    check: (out) => /\n/.test(out) && norm(out) === norm(plan),
  }),
  c('nm-text-speak', 'pls cn u get bred n milk frm the shop', '', 'Write that out properly, no text speak.', null, {
    needsModel: true,
    check: (out) =>
      /please/i.test(out) &&
      /\b(can|could|would) you\b/i.test(out) &&
      /bread/i.test(out) &&
      /milk/i.test(out) &&
      /from the shop/i.test(out) &&
      !/\b(pls|cn|u|n|frm|bred)\b/i.test(out) &&
      out.length < 90,
  }),
  c('nm-brother', 'I will collect the parcel tomorrow and I will pay on delivery.', '', 'Actually my brother is doing all that, not me.', null, {
    needsModel: true,
    check: (out) =>
      /brother/i.test(out) && !/\bI will\b/.test(out) && !/\bI'll\b/.test(out) && /parcel/i.test(out) && /tomorrow/i.test(out) && /pay/i.test(out) && out.length < 110,
  }),
]
