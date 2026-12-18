// Spoken edits with a checkable outcome, written the way the speech engine
// hands them over: capitalised, with a full stop, sometimes misheard. Used by
// the unit tests (the cases the built-in engine must get exactly right) and by
// the model benchmark in server/test/edit-bench.mjs.
//
// mode 'cursor':   the whole text is `before` + `after`, cursor in between;
//                  the answer is the whole edited text.
// mode 'selected': the answer replaces `selected` only.
// `want` is the exact answer, or a list of acceptable ones. `check` is used
// where many answers are right. `needsModel` marks the instructions no fixed
// rule can carry out.

const note =
  "Hi Sarah, thanks for sending the report yesterday. I read it on the train and I think the numbers look good. Lets meet on Monday at the office to go over the budget. Their going to need a decision by the end of the week."

const email =
  "Hello team,\n\nThe launch is planned for March 3rd. We still need to finish the pricing page and test the checkout flow. Marcus will handle the pricing page. I will send a status update every friday.\n\nThanks,\nDana"

const long =
  "The quarterly review covered four areas. First, revenue grew eight percent compared with the previous quarter, driven mostly by renewals. Second, support tickets fell after the new onboarding guide went live in April. Third, the mobile app shipped offline mode, which customers had asked for since last year. Fourth, hiring is behind plan because two offers were declined. We agreed to revisit the hiring plan in two weeks. Priya will draft a proposal for a referral bonus. Tom will check whether the contractor budget can cover the gap until then. The next review is scheduled for the ninth of July at ten in the morning. Please send agenda items to Priya by the first of July. If you cannot attend, name a delegate who can make decisions for your team. Finally, thank you all for the work that went into this quarter."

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

const at = (text, marker) => {
  const i = text.indexOf(marker)
  return [text.slice(0, i), text.slice(i)]
}

export const cases = [
  // --- replace one thing with another, said the usual ways ---
  c('replace-with', note, '', 'Replace Monday with Tuesday.', note.replace('Monday', 'Tuesday')),
  c('change-to', note, '', 'Change Monday to Wednesday.', note.replace('Monday', 'Wednesday')),
  c('change-phrase', note, '', 'Change at the office to on Zoom.', note.replace('at the office', 'on Zoom')),
  c('polite', note, '', 'Can you please change Sarah to Sara?', note.replace('Sarah', 'Sara')),
  c('should-be', note, '', 'Yesterday should be this morning.', note.replace('yesterday', 'this morning')),
  c('instead-of', note, '', 'Use Friday instead of Monday.', note.replace('Monday', 'Friday')),
  c('not-x', note, '', "It's the plan, not the budget.", note.replace('the budget', 'the plan')),
  c('the-word', note, '', 'Replace the word train with the word bus.', note.replace('train', 'bus')),
  c('case-insensitive', note, '', 'Change monday to thursday.', note.replace('Monday', 'Thursday'), {
    check: (out) => /on thursday at the office/i.test(out) && out.replace(/thursday/i, 'Monday') === note,
  }),
  c('number', email, '', 'Change March 3rd to March 10th.', email.replace('March 3rd', 'March 10th')),
  c('sentence-start', note, '', 'Replace hi with hello.', note.replace('Hi Sarah', 'Hello Sarah')),
  c('nearest-to-cursor', ...at('Call Tom today. Email Tom tomorrow. Pay Tom on Friday.', ' Pay'), 'Change Tom to Tim.', 'Call Tom today. Email Tim tomorrow. Pay Tom on Friday.'),
  c('long-text', long, '', 'Change two weeks to three weeks.', long.replace('in two weeks', 'in three weeks')),
  c('long-name', long, '', 'Replace Tom with Miguel.', long.replace('Tom', 'Miguel')),

  // --- corrections of what the speech engine misheard ---
  c('misheard-meant', note, '', "I meant they're.", note.replace('Their going', "They're going")),
  c('misheard-lets', note, '', "Change lets to let's.", note.replace('Lets meet', "Let's meet")),
  c('soundalike', 'We put the boat up for sail last week. Nobody called yet.', '', 'I meant sale.', 'We put the boat up for sale last week. Nobody called yet.'),
  c('soundalike-name', 'I talked to Catherine about the lease. She will call back.', '', 'I said Kathryn.', 'I talked to Kathryn about the lease. She will call back.'),

  // --- saying it again, correctly ---
  c('respeak-phrase', note, '', 'Meet on Thursday at the office.', note.replace('meet on Monday at the office', 'meet on Thursday at the office')),
  c('respeak-sentence', note, '', 'I read it on the plane and I think the numbers look great.', note.replace('I read it on the train and I think the numbers look good.', 'I read it on the plane and I think the numbers look great.')),
  c('respeak-email', email, '', 'Marcus will handle the checkout page.', email.replace('Marcus will handle the pricing page.', 'Marcus will handle the checkout page.')),

  // --- delete ---
  c('delete-word', note, '', 'Delete yesterday.', note.replace(' yesterday', '')),
  c('delete-phrase', note, '', 'Remove on the train.', note.replace(' on the train', '')),
  c('delete-last-sentence', note, '', 'Delete the last sentence.', note.replace(' Their going to need a decision by the end of the week.', '')),
  c('scratch-that', note, '', 'Scratch that.', note.replace(' Their going to need a decision by the end of the week.', '')),
  c('delete-last-word', 'I will bring the slides and the handouts tomorrow', '', 'Delete the last word.', 'I will bring the slides and the handouts'),
  c('delete-last-two', 'I will bring the slides and the handouts tomorrow morning', '', 'Delete the last two words.', 'I will bring the slides and the handouts'),
  c('delete-first-sentence', note, '', 'Remove the first sentence.', note.replace('Hi Sarah, thanks for sending the report yesterday. ', '')),

  // --- capital letters ---
  c('capitalize', email, '', 'Capitalize friday.', email.replace('friday', 'Friday')),
  c('uppercase', note, '', 'Make decision uppercase.', note.replace('decision', 'DECISION')),
  c('lowercase', 'Please read the IMPORTANT notice before you sign.', '', 'Lowercase important.', 'Please read the important notice before you sign.'),

  // --- insert ---
  c('add-after', note, '', 'Add morning after Monday.', note.replace('Monday', 'Monday morning')),
  c('add-before', note, '', 'Insert final before report.', note.replace('the report', 'the final report')),
  c('comma-after', 'Before we start let me thank everyone for coming.', '', 'Add a comma after start.', 'Before we start, let me thank everyone for coming.'),
  c('question-mark', 'Are you free on Thursday.', '', 'End it with a question mark.', 'Are you free on Thursday?'),
  c('append', 'I will send the contract tonight.', '', 'Add see you tomorrow at the end.', 'I will send the contract tonight. See you tomorrow.'),

  // --- a selection ---
  s('sel-respeak', 'Lets meet on ', 'Monday', ' at the office.', 'Tuesday.', 'Tuesday'),
  s('sel-respeak-phrase', 'We should ', 'ship it next week', ' if the tests pass.', 'Ship it in two weeks.', 'ship it in two weeks'),
  s('sel-respeak-sentence', 'Hi Sarah. ', 'I read it on the train.', ' The numbers look good.', 'I read it on the plane this morning.', 'I read it on the plane this morning.'),
  s('sel-change-to', 'Lets meet on ', 'Monday', ' at the office.', 'Change it to Friday.', 'Friday'),
  s('sel-replace-inside', '', 'Marcus will handle the pricing page.', '', 'Replace Marcus with Elena.', 'Elena will handle the pricing page.'),
  s('sel-uppercase', 'This is ', 'very important', ' to us.', 'Uppercase.', 'VERY IMPORTANT'),
  s('sel-capitalize', 'See you on ', 'friday', '.', 'Capitalize it.', 'Friday'),

  // --- instructions only a language model can carry out ---
  c('formal', 'hey can u send me the file when u get a chance thx', '', 'Make it more formal.', null, {
    needsModel: true,
    check: (out) => out.length > 20 && !/\bu\b|thx|hey/i.test(out) && /file/i.test(out),
  }),
  c('grammar', 'Me and him goes to the store yesterday and buyed three apple.', '', 'Fix the grammar.', null, {
    needsModel: true,
    check: (out) => /went/i.test(out) && /bought/i.test(out) && /apples/i.test(out) && out.length < 90,
  }),
  c('semantic-move', note, '', 'Move the meeting to Friday.', note.replace('Monday', 'Friday'), { needsModel: true }),
  c('semantic-name', email, '', 'Elena is doing the pricing page, not Marcus.', email.replace('Marcus will handle', 'Elena will handle'), { needsModel: true }),
  c('shorten', 'I just wanted to quickly reach out and let you know that, unfortunately, I am not going to be able to make it to the meeting that we had scheduled for tomorrow afternoon.', '', 'Make it shorter.', null, {
    needsModel: true,
    check: (out) => out.length > 15 && out.length < 120 && /meeting|tomorrow/i.test(out),
  }),
  c('long-semantic', long, '', 'The next review is on the tenth of July, not the ninth.', long.replace('the ninth of July', 'the tenth of July'), { needsModel: true }),
  c('bullet', 'We need milk, eggs, bread and coffee.', '', 'Turn this into a bulleted list.', null, {
    needsModel: true,
    check: (out) => (out.match(/^\s*[-•*]\s*\S/gm) || []).length >= 4 && /milk/i.test(out) && /coffee/i.test(out),
  }),
  s('sel-formal', 'Hi Dana, ', 'gimme the numbers asap', ' so I can finish the deck.', 'Make this polite.', null, {
    needsModel: true,
    check: (out) => out.length > 10 && out.length < 120 && !/gimme/i.test(out) && /numbers|figures/i.test(out),
  }),
  s('sel-translate', '', 'See you tomorrow.', '', 'Translate to Spanish.', null, {
    needsModel: true,
    check: (out) => /ma[nñ]ana/i.test(out) && out.length < 40,
  }),
  s('sel-grammar', 'Quick note: ', 'their going too the park', ' after lunch.', 'Fix the spelling.', null, {
    needsModel: true,
    check: (out) => /they're going to the park|they are going to the park/i.test(out) && out.length < 40,
  }),
]

// What the app would type. A model sometimes changes more than it was asked.
export function passes(testCase, output) {
  if (typeof output !== 'string') return false
  const out = output.trim()
  if (testCase.check) return testCase.check(out)
  const wants = Array.isArray(testCase.want) ? testCase.want : [testCase.want]
  return wants.some((w) => w.trim() === out)
}
