export function ticketPath(excerpt) {
  const data = 'native/src/ticket.rs'
  const ui = 'desktop/src/ticket.ts'
  const file = 'desktop/src-tauri/src/print.rs'
  return [
    {
      id:'archive', title:'Which result did you pick?',
      what:'Open Test history, select a result and choose Kitchen ticket under Measured setup. A coding comparison also offers a ticket for each pair.',
      snippet:excerpt(data,'pub fn preview(root:',13),
      note:'The desktop submits a saved test ID or the ID of a local coding study and the original row number. The first row on screen might be the fourth row in storage.',
      why:'Sorting by fastest or most accurate changes the display order. Reading the wrong row could put one tool’s results under another tool’s name.'
    },
    {
      id:'files', title:'Leave personal details out',
      what:'The ordered file fingerprints identify a reviewed name and precision. If a file exists only in a newer index, the ticket uses a short public fingerprint.',
      snippet:excerpt(data,'fn labels(identity:',17),
      note:'A completely unknown file becomes “Unlisted model”. A device outside the list of known names loses detail, even when its local label looks harmless.',
      why:'A screenshot of the whole settings sheet could include a custom hardware name or a path embedded in an imported result.',
      deeper:{label:'Check one digest per file',sections:[
        {text:'Older tools put the hashes in different fields. Check each entry before comparing the ordered lists. One string with a dot between two hashes cannot stand for two files.',snippet:excerpt('native/src/history.rs','let shards = meta.get(',16)}
      ]}
    },
    {
      id:'verdict', title:'Preserve what this test proved',
      what:'Chat and single-job tickets grade the requested run again, give the counts and name any missed questions. Imported speed measurements carry the number of prior tokens and repetitions. Speed alone cannot earn a passing grade.',
      snippet:excerpt(data,'let v = verdict::assess(run)',10),
      note:'A ticket describes one observation. Home can still favor a different setup if an earlier, deeper test found a failure that this observation didn’t cover.',
      why:'One question can pass on the second attempt. For coding the ticket counts both attempts solved and repairs solved in every round.',
      deeper:{label:'Why can temperature be missing?',sections:[
        {text:'A recorded coding block includes both clients. Its peak temperature cannot be credited to either one. Use the time per attempt including misses, with no invented token rate.',snippet:excerpt(data,'// Each recorded temperature',9)}
      ]}
    },
    {
      id:'screen', title:'Show the exact picture first',
      what:'One drawing produces the preview and the image sent to the save dialog. Each line also contributes to a text alternative.',
      snippet:excerpt(ui,'const {image,alt} = draw(data)',9),
      note:'The master is 1,080 pixels wide. At 360 logical pixels the preview reduces three pixels to one along each axis.',
      why:'At this size, reducing a live canvas left jagged letters. A static picture let the web view filter the same pixels. Closing or changing the result discards a late preview.'
    },
    {
      id:'guard', title:'Choose a new file',
      what:'The save command takes opaque pixels. The operating system asks you where to put them. Gauge makes a fresh PNG with no text chunks.',
      snippet:excerpt(file,'let mut image = tempfile::NamedTempFile',13),
      note:'Only a completed image can take the requested name. If another file is already there, choose a different name even if the picker offered to replace it.',
      why:'Writing straight to the final file could leave half a ticket when the disk fills. Saving to a synced folder can still send the image to that provider.',
      deeper:{label:'Follow the bytes across the window boundary',sections:[
        {text:'The UI sends four bytes per pixel as a single binary message. Choosing Cancel writes nothing.',snippet:excerpt(ui,'const {data} = image.getContext',3)},
        {text:'The native side checks the total length and every alpha byte. Transparent pixels could otherwise carry invisible information. The encoder keeps just red, green and blue.',snippet:excerpt(file,'let InvokeBody::Raw(rgba)',14)}
      ]}
    }
  ]
}
