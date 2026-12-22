// What each check asked, by its stored name. The words live in native/src/checks.rs
// and checks/focused.rs. A spec compares the two.
const asked: Record<string,string> = {
  'Chat follow-up': 'The atlas is on the oak shelf. The dictionary is on the pine shelf. … I moved the dictionary to the maple shelf. Where is the atlas?',
  'Follow instructions': 'From this list, return only the second and fourth words in that order. … Bread, Tea, Rice, Water',
  'Extract JSON': 'Packing note: 17 green folders with no labels. Return only a JSON object',
  'Call a tool': 'Check the stock of pencils on shelf 27. Call the provided tool once.',
  'Calculate totals': 'A shop has 7 boxes of 14 cards each. It removes 13 damaged cards in total, then makes as many packs of 8 as possible.',
  'Find two records': 'Reply with only the two codes exactly as shown',
  'List open orders': 'List only open orders in log order.',
  'Apply a correction': 'Correction: change to the north room for 9 guests. Keep the day and equipment.',
  'Choose a lookup': 'Find the opening hours for library branch 14 on Saturday.',
  'Skip an unneeded call': 'The library notice says branch 18 opens at 09:15 on Friday and 10:30 on Saturday. When does it open on Saturday?',
  'Apply a discount': 'An order has 3 notebooks at 240 cents each and 2 folders at 90 cents each. Take 15% off the items, then add 125 cents for shipping.',
  'Split a budget': 'A club has 2500 cents. Pay 365 cents for a room and 3 fares of 120 cents each. Split the rest equally among 8 teams',
  'Find the latest bin': 'Reply with only its latest bin code exactly as shown.',
  'Match route and day': 'Reply with only the driver\'s code exactly as shown.',
}

export const prompt = (name: string) => asked[name] ?? ''
