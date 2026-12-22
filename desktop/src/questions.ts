// What each check asked, by its stored name. The words live in native/src/checks.rs
// and checks/focused.rs, and a spec compares the two. “…” marks anything left out.
const asked: Record<string,string> = {
  'Chat follow-up': 'The atlas is on the oak shelf. The dictionary is on the pine shelf. … I moved the dictionary to the maple shelf. Where is the atlas? Reply with only the wood name in lowercase.',
  'Follow instructions': 'From this list, return only the second and fourth words in that order. Use lowercase with one slash between the words and no spaces. Bread, Tea, Rice, Water',
  'Extract JSON': 'Packing note: 17 green folders with no labels. Return only a JSON object with exactly these fields: color (lowercase string), count (integer), labeled (boolean).',
  'Call a tool': 'Check the stock of pencils on shelf 27. Call the provided tool once. Use the item name exactly as written. Do not add a message.',
  'Calculate totals': 'A shop has 7 boxes of 14 cards each. It removes 13 damaged cards in total, then makes as many packs of 8 as possible. Return only a JSON object with exactly two integer fields: packs (full packs) and loose (cards left over).',
  'Find two records': '… Reply with only the two codes exactly as shown, separated by a slash. No spaces.',
  'List open orders': 'Order log: Q-08 open 14 units B-17 cancelled 5 units M-42 open 3 units A-05 shipped 9 units List only open orders in log order. Return only a JSON object with exactly two fields: …',
  'Apply a correction': 'Booking: west room on Tuesday for 12 guests with a projector. Correction: change to the north room for 9 guests. Keep the day and equipment. Return only the corrected booking as a JSON object with exactly four fields: …',
  'Choose a lookup': 'Find the opening hours for library branch 14 on Saturday. Call the appropriate tool once. Use a lowercase day name. Do not add a message.',
  'Skip an unneeded call': 'The library notice says branch 18 opens at 09:15 on Friday and 10:30 on Saturday. When does it open on Saturday? Use only the notice. Do not call any tools. Reply with only the time in HH:MM format.',
  'Apply a discount': 'An order has 3 notebooks at 240 cents each and 2 folders at 90 cents each. Take 15% off the items, then add 125 cents for shipping. Return only a JSON object with exactly two integer fields in cents: savings (the discount) and total (the final amount due).',
  'Split a budget': 'A club has 2500 cents. Pay 365 cents for a room and 3 fares of 120 cents each. Split the rest equally among 8 teams, giving each as many whole cents as possible. Return only a JSON object with exactly two integer fields: per_team (cents for each team) and leftover (cents left after the split).',
  'Find the latest bin': '… Reply with only its latest bin code exactly as shown.',
  'Match route and day': '… Reply with only the driver\'s code exactly as shown.',
}

export const prompt = (name: string) => asked[name] ?? ''
