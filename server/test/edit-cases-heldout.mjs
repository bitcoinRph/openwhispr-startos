// Held-out spoken edits, written without sight of the implementation. Same
// shape as edit-cases.mjs: the instruction is what the speech engine hands
// over (capitalised, usually with a full stop, sometimes misheard).
//
// mode 'cursor':   the whole text is `before` + `after`, cursor in between;
//                  the answer is the whole edited text.
// mode 'selected': the answer replaces `selected` only.
// `want` is the exact answer, or a list of acceptable ones. `check` is used
// where many answers are right. `needsModel` marks the instructions no fixed
// rule can carry out.

const chat =
  'Running about ten minutes late, the bus broke down near the bridge. Save me a seat by the window. I will text you when I get off.'

const letter =
  'Dear Mr Okafor,\n\nThank you for your quote of the 4th of June. We would like to go ahead with the kitchen refit for 2,400 pounds. Could your team start on the 16th? Our neighbour has agreed to let you park in her driveway.\n\nKind regards,\nHelen Marsh'

const list = 'Shopping: oat milk, two lemons, brown rice, olive oil, tinned tomatoes, dish soap'

const address =
  'Please deliver to 42 Larch Avenue, flat 3, and ring the bell marked Nowak. Someone is home after 6 pm.'

const garden =
  'Garden notes\n\nThe tomatoes need water every evening. The beans are climbing well but the lettuce has bolted. I should buy more compost before the weekend.\n\nNext year I want to try growing garlic. Plant it in october and harvest in early summer.'

const folders = 'Bring the red folder to Anna. Leave the blue folder with Raj. The green folder stays here.'

// 150+ words, one paragraph
const trip =
  'Here is the plan for the trip. We fly out on Friday evening and land in Lisbon just before midnight. A driver from the hotel will meet us at arrivals, so there is no need to book a taxi. On Saturday we have the whole day free. I suggest the tram up to the castle in the morning and lunch by the river. The cooking class starts at five and lasts about three hours. On Sunday we take the early train to Sintra. Tickets are cheaper online, so I will buy them tonight. Bring comfortable shoes because the walk up to the palace is steep. We are staying three nights and fly home on Monday afternoon. Checkout is at eleven, but the hotel will keep our bags until we leave for the airport. Please send me your passport numbers by Wednesday so I can finish the booking. Let me know if you have any questions.'

// 150+ words, several paragraphs
const handover =
  'Handover for next week\n\nI am away from Monday to Friday, so here is what needs attention. The supplier invoice from Brightwell has to be approved by Tuesday, otherwise we lose the early payment discount. Jorge has the purchase order number if finance asks for it. The new intern starts on Wednesday. Her laptop is in the cupboard behind my desk and her badge should be ready at the front desk.\n\nThe client workshop is on Thursday at two in the large meeting room. Catering is booked for fourteen people, but please confirm the final headcount with Amira the day before. The slides are in the shared folder under workshops. Do not change the pricing slide without checking with me first.\n\nIf anything urgent comes up, call my mobile rather than emailing. I will check messages once a day in the evening. Everything else can wait until I am back on the following Monday.'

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

const count = (out, re) => (out.match(re) || []).length

export const cases = [
  // --- replace one thing with another, in whatever words come out ---
  c('swap-for', chat, '', 'Swap bridge for station.', chat.replace('bridge', 'station')),
  c('hesitant-not', chat, '', "Um, actually it's the tram, not the bus.", chat.replace('the bus', 'the tram')),
  c('polite-switch', letter, '', 'Could you switch the 16th to the 23rd, please?', letter.replace('the 16th', 'the 23rd')),
  c('sentence-start-phrase', garden, '', 'Replace the beans with the peas.', garden.replace('The beans', 'The peas')),
  c('long-replace', trip, '', 'Please change eleven to noon.', trip.replace('at eleven', 'at noon')),
  // three "folder"s; the cursor sits right behind the one that is meant
  c('mid-nearest', ...at(folders, ' with Raj'), 'Change folder to binder.', folders.replace('blue folder', 'blue binder')),
  // the word to change is behind the cursor, not in front of it
  c('mid-target-after', ...at(chat, ' Save me'), 'Instead of text, say call.', chat.replace('text you', 'call you')),

  // --- corrections of what the speech engine misheard ---
  c('meant-whether', 'Let me know weather you can make it on Saturday. We are booking the table tonight.', '', 'Sorry, I meant whether.', 'Let me know whether you can make it on Saturday. We are booking the table tonight.'),
  c('said-brake', 'The mechanic says the rear break pads are worn. It will cost about ninety pounds.', '', 'No, I said brake.', 'The mechanic says the rear brake pads are worn. It will cost about ninety pounds.'),
  c('supposed-aisle', 'The pasta is in isle seven, next to the sauces.', '', "That's supposed to be aisle, not isle.", 'The pasta is in aisle seven, next to the sauces.'),
  c('correct-their', 'The kids left there shoes by the door again.', '', 'Correct there to their.', 'The kids left their shoes by the door again.'),

  // --- saying it again, correctly (no command words at all) ---
  c('respeak-whole-sentence', chat, '', 'Save me a seat by the door.', chat.replace('Save me a seat by the window.', 'Save me a seat by the door.')),
  c('respeak-part-of-sentence', chat, '', 'Broke down near the tunnel.', chat.replace('broke down near the bridge', 'broke down near the tunnel')),
  c('respeak-question', letter, '', 'Could your team start on the 18th?', letter.replace('Could your team start on the 16th?', 'Could your team start on the 18th?')),
  c('respeak-list-item', list, '', 'Almond milk.', list.replace('oat milk', 'almond milk')),
  c('respeak-homophone', 'Please bring the signed lease and too copies of your ID.', '', 'And two copies of your ID.', 'Please bring the signed lease and two copies of your ID.'),
  c('respeak-two-changes', 'I can pick you up from the station at six. Bring an umbrella, it looks like rain.', '', 'I can pick you up from the airport at half past six.', 'I can pick you up from the airport at half past six. Bring an umbrella, it looks like rain.'),
  c('respeak-long', trip, '', 'The cooking class starts at six and lasts about two hours.', trip.replace('The cooking class starts at five and lasts about three hours.', 'The cooking class starts at six and lasts about two hours.')),
  c('respeak-multi-para', handover, '', 'The client workshop is on Thursday at three in the small meeting room.', handover.replace('The client workshop is on Thursday at two in the large meeting room.', 'The client workshop is on Thursday at three in the small meeting room.')),
  c('respeak-mid-cursor', ...at(address, ' Someone'), 'Ring the bell marked Novak.', address.replace('ring the bell marked Nowak', 'ring the bell marked Novak')),

  // --- delete ---
  c('list-item-off', list, '', 'Take olive oil off the list.', list.replace(', olive oil', '')),
  c('get-rid-phrase', chat, '', 'Could you get rid of by the window?', chat.replace(' by the window', '')),
  c('erase-last-word', 'Tell Marta the keys are under the blue flowerpot outside', '', 'Erase the last word.', 'Tell Marta the keys are under the blue flowerpot'),
  c('long-final-sentence', trip, '', 'Actually, take out the final sentence.', trip.replace(' Let me know if you have any questions.', '')),
  c('delete-word-recap', address, '', 'Delete the word please.', address.replace('Please deliver', 'Deliver')),
  c('delete-last-paragraph', garden, '', 'Remove the last paragraph.', garden.replace('\n\nNext year I want to try growing garlic. Plant it in october and harvest in early summer.', '')),

  // --- capital letters ---
  c('capital-letter-month', garden, '', 'Give october a capital letter.', garden.replace('october', 'October')),
  c('all-caps', 'Reminder: the form is urgent and must be signed by both parents.', '', 'Put urgent in all caps.', 'Reminder: the form is URGENT and must be signed by both parents.'),
  c('lower-case-two-words', 'This is the FINAL version of the schedule, please print it.', '', 'Put final in lower case.', 'This is the final version of the schedule, please print it.'),
  c('caps-phrase', handover, '', 'Write do not in capital letters.', handover.replace('Do not change', 'DO NOT change')),

  // --- insert ---
  c('in-front-of', list, '', 'Put the word fresh in front of lemons.', list.replace('two lemons', 'two fresh lemons')),
  c('after-x-add', letter, '', 'After park, add overnight.', letter.replace('park in her', 'park overnight in her')),
  c('insert-before', address, '', 'Insert usually before home.', address.replace('is home', 'is usually home')),
  c('mid-insert-here', 'I do', ' want the extended warranty.', 'Add the word not here.', 'I do not want the extended warranty.'),
  c('append-end', 'I will drop the parcel at reception.', '', 'At the end, add call me if anything changes.', 'I will drop the parcel at reception. Call me if anything changes.'),

  // --- punctuation ---
  c('exclamation-swap', 'We won the regional final.', '', 'Change the period to an exclamation point.', 'We won the regional final!'),
  c('comma-after-however', 'The flight was on time. However the luggage did not arrive.', '', 'Put a comma after however.', 'The flight was on time. However, the luggage did not arrive.'),
  c('colon-after', 'Ingredients two eggs, a cup of sugar and a lemon.', '', 'Add a colon after ingredients.', 'Ingredients: two eggs, a cup of sugar and a lemon.'),

  // --- a selection: the new wording is simply spoken ---
  s('sel-name', 'Ask ', 'Gregor', ' to lock up tonight.', 'Ingrid.', 'Ingrid'),
  s('sel-phrase-lower', 'Can you ', 'pick up the kids', ' at four?', 'Collect the children.', 'collect the children'),
  s('sel-sentence', 'Thanks for the update. ', 'I will look at it tonight.', ' Talk soon.', 'I will go through it over the weekend.', 'I will go through it over the weekend.'),
  s('sel-number', 'The total comes to ', '45', ' euros.', '54.', '54'),
  s('sel-make-that', 'Dinner is at ', "seven o'clock", ' at our place.', 'Make that half past seven.', 'half past seven'),
  s('sel-should-be-inside', '', 'Send the invoice to Carla by Friday.', '', 'Carla should be Dmitri.', 'Send the invoice to Dmitri by Friday.'),
  // only the first word loses its capital; the month keeps it
  s('sel-first-word-only', 'We can finish the kitchen ', 'next week', ' if the tiles arrive.', 'In March.', 'in March'),

  // --- instructions only a language model can carry out ---
  c('friendlier', 'The report is late again. Send it today.', '', 'Make it sound friendlier.', null, {
    needsModel: true,
    check: (out) =>
      out !== 'The report is late again. Send it today.' &&
      out.length > 20 &&
      out.length < 260 &&
      /report/i.test(out) &&
      /please|could|would|can you|thank|appreciate|hope|\bhi\b|hey|hello|kindly|when you|if you|mind|let me know/i.test(out),
  }),
  c('professional', 'yo boss cant come in today, got a nasty cold, back tmrw hopefully', '', 'Make this sound professional.', null, {
    needsModel: true,
    check: (out) =>
      out.length > 30 &&
      out.length < 320 &&
      !/\byo\b|tmrw|\bcant\b/i.test(out) &&
      /cold|sick|\bill\b|illness|unwell/i.test(out) &&
      /tomorrow/i.test(out),
  }),
  c('correct-grammar', 'She dont have no time for go to the bank because she working late.', '', 'Correct the grammar.', null, {
    needsModel: true,
    check: (out) =>
      out.length < 110 &&
      /(doesn['’]t|does not) have (any |the )?time|has no time/i.test(out) &&
      /to go to the bank/i.test(out) &&
      /(she is|she['’]s|she was) working late|she works late/i.test(out),
  }),
  c('one-sentence', 'I am writing to let you know that, after giving it a great deal of thought over the past few days, I have come to the conclusion that I would really prefer to postpone our lunch until some point next week, if that is at all possible for you.', '', 'Cut this down to one short sentence.', null, {
    needsModel: true,
    check: (out) => out.length > 15 && out.length < 120 && /lunch/i.test(out) && /next week/i.test(out),
  }),
  c('numbered-steps', 'First preheat the oven, then mix the batter, then bake for forty minutes.', '', 'Turn this into numbered steps.', null, {
    needsModel: true,
    check: (out) => count(out, /^\s*\d+[.)]\s*\S/gm) >= 3 && /oven/i.test(out) && /batter/i.test(out) && /bake/i.test(out),
  }),
  c('deadline-week', 'The draft is due on 12 March. Please send your comments before then.', '', 'Push the deadline back a week.', 'The draft is due on 19 March. Please send your comments before then.', { needsModel: true }),
  c('hour-earlier', 'The call starts at 3 pm and should take about an hour.', '', 'Make the call an hour earlier.', 'The call starts at 2 pm and should take about an hour.', { needsModel: true }),
  c('already-have', list, '', 'I already have the rice, so take that off.', list.replace(', brown rice', ''), { needsModel: true }),
  c('double-chairs', 'We need 12 chairs, 3 tables and 2 projectors for the workshop.', '', 'Double the number of chairs.', 'We need 24 chairs, 3 tables and 2 projectors for the workshop.', { needsModel: true }),
  c('title-doctor', letter, '', 'He is a doctor, so address him as Doctor Okafor.', [letter.replace('Mr Okafor', 'Dr Okafor'), letter.replace('Mr Okafor', 'Dr. Okafor'), letter.replace('Mr Okafor', 'Doctor Okafor')], { needsModel: true }),
  c('fix-spelling', 'I definately recieved the pacage on wendsday.', '', 'Fix the spelling mistakes.', 'I definitely received the package on Wednesday.', { needsModel: true }),
  c('brother-to-sister', 'My brother is visiting next week. He wants to see the museum and I promised to take him.', '', 'Change it so it is about my sister.', 'My sister is visiting next week. She wants to see the museum and I promised to take her.', { needsModel: true }),
  c('long-extra-night', trip, '', 'We are staying four nights, so we fly home on Tuesday.', [trip.replace('three nights', 'four nights').replace('on Monday afternoon', 'on Tuesday afternoon'), trip.replace('three nights', 'four nights').replace('on Monday afternoon', 'on Tuesday')], { needsModel: true }),
  s('sel-french', '', 'Thank you very much for your help.', '', 'Translate this into French.', null, {
    needsModel: true,
    check: (out) => /merci/i.test(out) && out.length < 60,
  }),
  s('sel-diplomatic', 'Dear Ms Li, ', 'your service was terrible and I want my money back', '. Regards, Tom', 'Make this more diplomatic.', null, {
    needsModel: true,
    check: (out) => out.length > 20 && out.length < 280 && !/terrible/i.test(out) && /refund|money back|reimburse|compensat/i.test(out),
  }),
]
