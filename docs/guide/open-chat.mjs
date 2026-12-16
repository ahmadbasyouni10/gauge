export function openChatPath(excerpt) {
  const app = 'desktop/src/app.ts'
  const session = 'native/src/session.rs'
  const message = 'desktop/src/message.ts'
  return [
    {
      id: 'runtime', title: 'Load the tested file again',
      what: 'After a chat test passes and clears any earlier failures, choose “Open chat” on the verdict or on Home.',
      snippet: excerpt(session, 'if offer.job == Job::Chat', 'let mut run = measure('),
      note: 'Follow the return inside the braces. Chat exits before the writing test, answer checks and database write.',
      why: 'The test releases the model so it won’t occupy memory while you read the result. Starting chat checks the setup and available memory again.',
      deeper: {label: 'What can this button start?', sections: [
        {text: 'If a shorter test leaves an earlier failure unresolved, the result puts a retest first. You can still try the model in chat.', snippet: excerpt('desktop/src/results.ts', 'const chatLabel =', 2)},
        {text: 'Rust requires the model and engine on disk. A missing copy blocks the launch. Opening chat cannot authorize a download.', snippet: excerpt(session, 'if self.job != Job::Test', 6)}
      ]}
    },
    {
      id: 'guard', title: 'Match the reply to the question',
      what: 'Rust numbers each session. The window numbers each message. If delivery is uncertain, the window checks both numbers before it shows a reply.',
      snippet: excerpt(app, 'Either a rejected message', "await poll(turn, 'chat')", -1),
      note: 'The turn number also changes when you leave the conversation. A late response then belongs to an older screen.',
      why: 'The worker might already be answering. An automatic retry could ask the same question twice.',
      deeper: {label: 'Match the reply on both sides', sections: [
        {text: 'Pasting 4,602 characters used to drop the last 602. The window now keeps the whole draft and counts Unicode code points after trimming outer whitespace, just as the Rust worker does. A character like 𐐀 takes two JavaScript string positions but only one place in this limit. The model has a separate limit in tokens.', snippet: excerpt(app,'Match Rust str::trim','draftWarning(field, problem, extra > 0)')},
        {text: 'A delayed message could otherwise reach a later chat after you pressed Stop. Rust checks the current session, then accepts a new reply number only when that worker is ready.', snippet: excerpt(session, 'let mut state = t.progress.lock()', '.try_send(text)')},
        {text: 'Rust clears the previous output and updates the number under the same lock. The worker cannot write new tokens until it gets that lock.', snippet: excerpt(session, 'The worker writes tokens under the same lock', 'state.reply_id = Some(reply_id)')},
        {text: 'The worker can start answering before the window hears that Send succeeded. When the session and message numbers match, Gauge can use that reply immediately. A later acknowledgement cannot start a second reader.', snippet: excerpt(app, "if (phase === 'sending' && st.replyId", "return poll(turn, 'chat', st)", -2)},
        {text: 'The window checks both partial and complete replies. If delivery is uncertain, Gauge says so and leaves the choice to you.', snippet: excerpt(app, "case 'ready':", "break")}
      ]}
    },
    {
      id: 'runtime', title: 'Give the next question its context',
      what: 'Ask “Why does a bicycle lean into a turn?” Then ask “What if it stays upright?” The worker sends the conversation so far to the local server with each question.',
      snippet: excerpt(session, 'messages.push(json!({"role":"user"', '        )?;'),
      note: 'Chat lets the server reuse earlier prompt calculations. As text arrives, the worker appends it to the reply the window reads.',
      why: 'The first question tells the model what “it” refers to. The conversation stays in memory for this session and never becomes a test result.',
      deeper: {label: 'Where the conversation lives', sections: [
        {text: 'Each chat starts with an empty list. The worker signals that it can accept the first question.', snippet: excerpt(session, 'let mut messages: Vec<Value>', 'p.stage(Stage::Ready, None)')},
        {text: 'The worker adds the answer to the list before accepting another question. A separate flag tells the window if the answer reached its limit.', snippet: excerpt(session, 'p.lock().truncated = response.finish', 'p.stage(Stage::Ready, None)')}
      ]},
      link: ['#concepts/cache', 'Try reusing earlier keys and values']
    },
    {
      id: 'screen', title: 'Show code without running it',
      what: 'A reply can contain HTML or an unfinished code block. Gauge creates the display elements itself and puts the model’s words into text nodes.',
      snippet: excerpt(message, 'export function answer(node:', 'node.replaceChildren(fragment)'),
      note: 'If the model stops halfway through a code block, the unfinished example still appears as code.',
      why: 'An example image tag should stay visible as code. Treating it as part of the page could make the browser request an image.',
      deeper: {label: 'How partial answers reach the screen', sections: [
        {text: 'The same renderer draws each update. The window announces the finished reply once. A delivery notice has Gauge’s name on it. An empty stream can mean the model is still loading or thinking. The waiting message makes no claim about which.', snippet: excerpt(app, 'Announce the completed answer once', "else partial.textContent = `Waiting for", -1)},
        {text: 'For inline formatting, the renderer chooses emphasis or code. It inserts the surrounding words as plain text.', snippet: excerpt(message, 'function inline(parent:', 'parent.appendChild(document.createTextNode(text.slice(end)))')}
      ]}
    },
    {
      id: 'screen', title: 'Know when the chat ends',
      what: '“Stop & free memory” clears the conversation immediately. The worker waits ten minutes after opening or finishing a reply. Typing a draft does not reset its clock. The window can warn you in the last minute when it has contact with the worker.',
      snippet: excerpt(session, 'fn chat_idle_expired(', '            return true;'),
      note: 'If the worker fails or a game interrupts chat, the window keeps the visible reply and unsent draft for ten minutes. Copy what you need before closing.',
      why: 'A lost status update alone cannot tell you the worker stopped. Gauge keeps the conversation visible while it tries to reconnect.',
      deeper: {label: 'Two different ten-minute timers', sections: [
        {text: 'The worker checks the idle clock only while waiting for a message. If Rust accepted a message just as the timer fired, the slot is no longer Ready. The same lock keeps expiry from discarding that turn.', snippet: excerpt(session, 'let text = match inbox.recv_timeout', 'Err(mpsc::RecvTimeoutError::Disconnected)')},
        {text: 'After a confirmed interruption, a separate timer in the window clears the text only if you are still looking at that conversation.', snippet: excerpt(app, 'clearConversation = window.setTimeout(', '}, 600_000)')}
      ]},
      link: ['#test/5', 'See how a game interrupts the worker']
    }
  ]
}
