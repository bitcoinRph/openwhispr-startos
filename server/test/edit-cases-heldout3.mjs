// Third held-out set of spoken edits, written WITHOUT sight of the
// implementation (nothing under server/shim/ was read, nor the other held-out
// sets or the editor tests). Only the data format of edit-cases.mjs was used.
// The score on this file is meant to be an honest, blind measure.
//
// mode 'cursor':   the whole text is `before` + `after`, cursor in between;
//                  the answer is the whole edited text.
// mode 'selected': the answer replaces `selected` only.
// `want` is the exact answer, or a list of acceptable ones. `needsModel` cases
// have `want: null` and a `check` that accepts any reasonable answer.
//
// The instructions are what a speech engine hands over: capitalised, usually
// with a full stop, no quotation marks, digits where the text has words and
// the other way round, fillers left in.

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

// ---------------------------------------------------------------- texts ---

const mum =
  "Hi Mum, I'll pick the kids up from school at half past three. Can you have tea ready for five? Love you."

const dentist =
  'Dentist appointment moved to Thursday the 14th at 9:15. Bring the insurance card and the referral letter.'

const packing =
  'Things to pack:\n- passports\n- sun cream\n- phone chargers\n- swimming goggles\n- the blue cool bag'

const parcel =
  'Please deliver to 42 Hawthorn Lane, Flat 3, Leeds LS6 2QR. Leave it with the neighbour at number 44 if nobody is in.'

const plumber =
  'The plumber is coming on Wednesday between eight and twelve. He needs access to the boiler cupboard, so please move the ironing board. His number is 07700 900143 in case he is late.'

const chemist = 'Need from the chemist: plasters, paracetamol, cough syrup and a thermometer.'

const football =
  'Football practice is on Saturday at ten. The cup match is the following Saturday, kick-off at two.'

const cake =
  "Jess is bringing the cake. Can you remind Jess about the candles? I'll text Jess the address."

const hall =
  "We need to book the whole for Saturday's party. It holds sixty people and there is a small kitchen."

// One paragraph, a little over 170 words.
const trip =
  'Dear parents, the Year 5 trip to the science museum is on Friday the 21st of November. The coach leaves the school gate at 8:30 sharp, so please have your child in the playground by quarter past eight. Children should wear school uniform and comfortable shoes, and bring a packed lunch in a named bag with no glass bottles or fizzy drinks. We expect to be back at school by 3:45, but traffic on the ring road can be heavy, so we will send a text message if we are running late. The cost is twelve pounds per child, which covers the coach and the workshop. Please pay through the school app by Monday the 10th. If your child takes medication during the day, hand it to Mrs Okafor at the office in a labelled envelope before the trip. We still need three more adult helpers, so let Mr Brennan know if you can spare the day. Thank you for your support.'

// Several paragraphs separated by blank lines, about 190 words.
const landlord =
  'Hi Gareth,\n\nThanks for coming round last week to look at the damp in the back bedroom. The dehumidifier you left has helped a bit, but the patch above the window is still spreading and the wallpaper has started to peel. I have attached four photos so you can see how it looks now.\n\nThe roofer you mentioned has not been in touch yet. Could you chase him, or send me his number so I can ring him myself? I am working from home on Tuesdays and Thursdays, so either of those days would suit for a visit. Any other day I can leave a key with Priti at number nine.\n\nOn a separate note, the rent went out on the first as usual, but my bank shows it as pending. Let me know if it has not arrived by Friday and I will ring them.\n\nOne last thing. The smoke alarm in the hallway keeps beeping, and I think it needs a new battery. I am happy to change it if you tell me which type it takes.\n\nBest wishes,\nHelen'

const bins =
  'The recycling goes out on alternate Mondays. On the weeks when it is not the recycling that is being taken it is the general rubbish that they take instead of it. Garden waste is the first Wednesday of the month.'
const binsFirst = 'The recycling goes out on alternate Mondays.'
const binsSecond =
  'On the weeks when it is not the recycling that is being taken it is the general rubbish that they take instead of it.'
const binsThird = 'Garden waste is the first Wednesday of the month.'

const stiff =
  "Dear Mr Hargreaves, I regret to inform you that I shall be unable to attend the residents' meeting on the evening of the 5th owing to a prior engagement."

const barbecueItems = ['burgers', 'sausages', 'bread rolls', 'coleslaw', 'charcoal']

export const cases = [
  // --- one word or phrase for another, said the ways people say it ---
  c('swap-for', plumber, '', 'Swap Wednesday for Friday.', plumber.replace('Wednesday', 'Friday')),
  c('should-say-not', dentist, '', 'Um, it should say 9:45 not 9:15.', dentist.replace('9:15', '9:45')),
  // The text spells the time out, the engine wrote digits: either form is fine.
  c('put-where-digits', mum, '', 'Actually put quarter to 4 where it says half past 3.', [
    mum.replace('half past three', 'quarter to four'),
    mum.replace('half past three', 'quarter to 4'),
  ]),
  c('no-i-said', parcel, '', 'No, I said flat 5.', parcel.replace('Flat 3', 'Flat 5')),
  c('second-occurrence', football, '', 'Make the second Saturday a Sunday.', football.replace('the following Saturday', 'the following Sunday')),
  c('everywhere', cake, '', 'Everywhere it says Jess make it Jessica.', cake.replaceAll('Jess', 'Jessica')),
  c('is-wrong-its', landlord, '', "Four photos is wrong, it's six photos.", landlord.replace('four photos', 'six photos')),

  // --- the engine misheard a word; the user says the right one ---
  c(
    'mis-mail',
    'I left the keys with the porter at the front desk. He said the male had already been collected.',
    '',
    'I meant mail.',
    'I left the keys with the porter at the front desk. He said the mail had already been collected.',
  ),
  c(
    'mis-buy',
    'Can you by some stamps on your way home? We need about ten.',
    '',
    'No, buy, as in buy something.',
    'Can you buy some stamps on your way home? We need about ten.',
  ),
  c(
    'mis-sean',
    'Give the signed form to Shawn in accounts before lunch.',
    '',
    'The name is spelled Sean.',
    'Give the signed form to Sean in accounts before lunch.',
  ),
  c('mis-hall', ...at(hall, ' It holds'), 'Hall, not whole.', hall.replace('the whole', 'the hall')),
  c(
    'mis-their',
    'The neighbours said there dog got out again last night. Can you check the side gate?',
    '',
    'Their dog',
    'The neighbours said their dog got out again last night. Can you check the side gate?',
  ),

  // --- saying it again with a word or two different ---
  // The engine ended the re-spoken question with a full stop; the text keeps
  // its question mark.
  c('re-question', mum, '', 'Can you have dinner ready for six.', mum.replace('Can you have tea ready for five?', 'Can you have dinner ready for six?')),
  c('re-clause', plumber, '', 'Between nine and one.', plumber.replace('between eight and twelve', 'between nine and one')),
  // A clause from the middle of a sentence: no capital, no full stop.
  c('re-mid-sentence', trip, '', 'Bring a packed lunch in a labelled bag.', trip.replace('bring a packed lunch in a named bag', 'bring a packed lunch in a labelled bag')),
  c(
    're-para',
    ...at(landlord, '\n\nOn a separate note'),
    'I am working from home on Mondays and Fridays, so either of those days would suit for a visit.',
    landlord.replace('Tuesdays and Thursdays', 'Mondays and Fridays'),
  ),
  // The text has no capital and no full stop, and spells the number out.
  c('re-no-stop', 'running ten minutes late, save me a seat', '', 'Running 20 minutes late.', [
    'running twenty minutes late, save me a seat',
    'running 20 minutes late, save me a seat',
  ]),

  // --- delete ---
  c('del-phrase', mum, '', 'Take out love you.', "Hi Mum, I'll pick the kids up from school at half past three. Can you have tea ready for five?"),
  c(
    'del-middle-sentence',
    plumber,
    '',
    'Okay cut the middle sentence.',
    'The plumber is coming on Wednesday between eight and twelve. His number is 07700 900143 in case he is late.',
  ),
  c('del-list-item', packing, '', 'Take sun cream off the list.', 'Things to pack:\n- passports\n- phone chargers\n- swimming goggles\n- the blue cool bag'),
  c('del-inline-item', chemist, '', "We don't need the paracetamol, get rid of it.", 'Need from the chemist: plasters, cough syrup and a thermometer.'),
  // The comma before the deleted words must not be left dangling.
  c('del-last-four', 'We can do Tuesday or Wednesday, whichever suits you best', '', 'Scrap the last 4 words.', 'We can do Tuesday or Wednesday'),
  // The sentence must start with a capital again and lose the comma.
  c('del-lead-in', landlord, '', 'Get rid of on a separate note.', landlord.replace('On a separate note, the rent', 'The rent')),

  // --- capital letters ---
  c(
    'cap-letter',
    'remind everyone the deadline is friday, no exceptions',
    '',
    'Friday needs a capital F.',
    'remind everyone the deadline is Friday, no exceptions',
  ),
  c('caps-phrase', ...at(trip, ' We expect'), 'Put no glass bottles in all caps.', trip.replace('no glass bottles', 'NO GLASS BOTTLES')),
  c(
    'lower-word',
    'The bin lorry comes on Tuesdays so do NOT park across the drive overnight.',
    '',
    'Um, put the word not in small letters.',
    'The bin lorry comes on Tuesdays so do not park across the drive overnight.',
  ),
  c(
    'cap-start',
    'thanks for the lift this morning, you saved me',
    '',
    'Start it with a capital letter.',
    'Thanks for the lift this morning, you saved me',
  ),

  // --- insert ---
  c('ins-here', 'Can you grab ', 'milk and bread on the way home?', 'Put semi-skimmed here.', 'Can you grab semi-skimmed milk and bread on the way home?'),
  // The old first word is no longer first, so it loses its capital.
  c('ins-start', "Book club is at Moira's this month.", '', "Add Thursday's to the beginning.", "Thursday's book club is at Moira's this month."),
  c('ins-end', mum, '', 'Okay and at the end put see you tonight.', mum + ' See you tonight.'),
  c('ins-before', dentist, '', 'Pop signed in front of referral.', dentist.replace('the referral letter', 'the signed referral letter')),
  c('ins-after', ...at(plumber, ' His number'), 'After ironing board add and the hoover.', plumber.replace('the ironing board.', 'the ironing board and the hoover.')),
  c('ins-list', packing, '', 'Add insect repellent to the list.', packing + '\n- insect repellent'),

  // --- punctuation ---
  c(
    'q-mark',
    'Do you want me to bring anything on Sunday.',
    '',
    "That's a question, stick a question mark on the end.",
    'Do you want me to bring anything on Sunday?',
  ),
  c(
    'comma-after',
    "If it rains we'll move the barbecue indoors.",
    '',
    'There should be a comma after rains.',
    "If it rains, we'll move the barbecue indoors.",
  ),
  c(
    'period-to-bang',
    'Happy birthday Grandad. Hope you have a lovely day.',
    '',
    'Change the period after Grandad to an exclamation point.',
    'Happy birthday Grandad! Hope you have a lovely day.',
  ),
  c(
    'apostrophe',
    "It's Jacks turn to host the quiz night.",
    '',
    'Jacks needs an apostrophe.',
    "It's Jack's turn to host the quiz night.",
  ),

  // --- a selection: the answer is only what replaces it ---
  s('sel-respeak-word', 'The party starts at ', 'seven', ' on Saturday.', 'Half past seven.', 'half past seven'),
  s(
    'sel-respeak-sentence',
    'Hi Nadia. ',
    'The boiler man is coming on Tuesday.',
    ' Can you let him in?',
    'The boiler man is coming on Wednesday afternoon.',
    'The boiler man is coming on Wednesday afternoon.',
  ),
  s('sel-make-that', 'Your parcel will arrive on ', 'the 24th of February', '.', 'Make that the 3rd of March instead.', 'the 3rd of March'),
  s('sel-delete', 'Bring your swimming kit ', 'and a towel ', 'on Friday.', 'Just get rid of that.', ''),
  s('sel-all-caps', 'Write ', 'do not bend', ' on the envelope.', 'All caps please', 'DO NOT BEND'),
  s('sel-lower', 'This is not ', 'URGENT', ', reply when you can.', 'Make that lower case.', 'urgent'),
  s(
    'sel-inside-replace',
    '',
    'Collect Ben from nursery at 4 and take him to swimming.',
    ' Tea is in the fridge.',
    'Leo rather than Ben.',
    'Collect Leo from nursery at 4 and take him to swimming.',
  ),
  s('sel-cap-each', 'Please ask for ', 'mrs patel', ' at reception.', 'Each word should start with a capital.', 'Mrs Patel'),

  // --- instructions that need judgement: any reasonable answer passes ---
  c('nm-polite', 'yo dave cant make footy tonight my knee is knackered soz', '', 'Make this sound a bit more polite.', null, {
    needsModel: true,
    check: (out) =>
      out.length > 25 &&
      out.length < 220 &&
      /knee/i.test(out) &&
      /tonight|this evening/i.test(out) &&
      !/\byo\b|\bsoz\b|\bcant\b/i.test(out),
  }),
  c('nm-shorten-letter', landlord, '', 'Make the whole thing shorter, just the main points.', null, {
    needsModel: true,
    check: (out) =>
      out.length > 80 &&
      out.length < landlord.length * 0.6 &&
      /damp/i.test(out) &&
      /roofer/i.test(out) &&
      /rent/i.test(out) &&
      /alarm|battery/i.test(out),
  }),
  c('nm-grammar', 'Me and the kids was at the park when it start raining so we runned home.', '', 'Tidy up the grammar.', null, {
    needsModel: true,
    check: (out) =>
      /\bwere\b/.test(out) &&
      /started (raining|to rain)/.test(out) &&
      /\bran home\b/.test(out) &&
      !/runned/.test(out) &&
      out.length < 110,
  }),
  s('nm-sel-french', '', 'Thank you very much for the flowers.', '', 'Put that in French.', null, {
    needsModel: true,
    check: (out) => /merci/i.test(out) && /fleurs/i.test(out) && out.length < 70,
  }),
  c('nm-list', 'For the barbecue we need burgers, sausages, bread rolls, coleslaw and charcoal.', '', 'Make this a list, one thing per line.', null, {
    needsModel: true,
    // Every item sits on a line of its own.
    check: (out) => {
      const lines = out
        .split('\n')
        .map((l) => l.trim().toLowerCase())
        .filter(Boolean)
      return barbecueItems.every((item) =>
        lines.some((l) => l.includes(item) && barbecueItems.filter((other) => l.includes(other)).length === 1),
      )
    },
  }),
  c('nm-friendlier', 'You left the kitchen in a mess again. Clean it up before I get home.', '', 'Can you make that a bit friendlier.', null, {
    needsModel: true,
    check: (out) =>
      out.length > 20 &&
      out.length < 260 &&
      /kitchen/i.test(out) &&
      /please|could you|would you|can you|mind|thanks|thank you/i.test(out) &&
      !/in a mess again\. Clean it up/.test(out),
  }),
  c('nm-summarise', trip, '', 'Summarise this in a couple of sentences.', null, {
    needsModel: true,
    check: (out) => out.length > 40 && out.length < trip.length * 0.45 && /museum/i.test(out) && /Friday|21/.test(out),
  }),
  c('nm-clearer-second', bins, '', "Rewrite the second sentence so it's clearer.", null, {
    needsModel: true,
    // First and third sentences untouched, the second one different and shorter.
    check: (out) => {
      if (!out.startsWith(binsFirst) || !out.endsWith(binsThird)) return false
      if (out.length < binsFirst.length + binsThird.length) return false
      const middle = out.slice(binsFirst.length, out.length - binsThird.length).trim()
      return middle.length > 15 && middle.length < binsSecond.length && /rubbish|waste|bin/i.test(middle)
    },
  }),
  c('nm-pushed-week', dentist, '', 'Actually the appointment got pushed back a week.', null, {
    needsModel: true,
    check: (out) =>
      /Thursday the 21st at 9:15/.test(out) && /insurance card/.test(out) && /referral letter/.test(out) && !/14th/.test(out),
  }),
  c(
    'nm-we',
    'I wanted to thank you for the lovely weekend. I really enjoyed the walk on Sunday and I hope to see you again soon.',
    '',
    'Make it from both of us, so we instead of I.',
    null,
    {
      needsModel: true,
      check: (out) => /\bwe\b/i.test(out) && !/\bI\b/.test(out) && /weekend/.test(out) && /Sunday/.test(out) && out.length < 170,
    },
  ),
  c('nm-casual', stiff, '', 'This is too stiff, make it casual.', null, {
    needsModel: true,
    check: (out) =>
      out.length > 20 &&
      out.length < stiff.length &&
      /meeting/i.test(out) &&
      /5th|fifth/i.test(out) &&
      !/regret to inform|shall be unable|owing to|prior engagement/i.test(out),
  }),
  s('nm-sel-spelling', 'PS ', "definately bring you're wellies its going to be muddy", '', 'Fix the spelling and punctuation.', null, {
    needsModel: true,
    check: (out) =>
      /definitely/i.test(out) &&
      /your wellies/i.test(out) &&
      /it['’]s|it is/i.test(out) &&
      !/definately/i.test(out) &&
      out.length < 80,
  }),
  c(
    'nm-steps',
    'To reset the router unplug it wait thirty seconds plug it back in and then wait for the green light.',
    '',
    'Turn that into numbered steps.',
    null,
    {
      needsModel: true,
      check: (out) =>
        (out.match(/^\s*\d+[.):]/gm) || []).length >= 3 && /unplug/i.test(out) && /thirty|30/i.test(out) && /green light/i.test(out),
    },
  ),
  c('nm-past-tense', 'I drop the forms at the council office and they stamp them while I wait.', '', 'Put this in the past tense.', null, {
    needsModel: true,
    check: (out) =>
      /dropped/.test(out) && /stamped/.test(out) && /waited/.test(out) && /council office/.test(out) && out.length < 110,
  }),
  c('nm-reorder', dentist, '', 'Swap it round so the bit about what to bring comes first.', null, {
    needsModel: true,
    check: (out) =>
      /insurance card/.test(out) &&
      /referral letter/.test(out) &&
      /Thursday/.test(out) &&
      /14th/.test(out) &&
      /9:15/.test(out) &&
      out.indexOf('insurance card') < out.indexOf('Thursday'),
  }),
]
