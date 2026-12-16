export function rawCase(request, res, chunk) {
  const user = request.messages.findLast(message => message.role === 'user');
  const content = user?.content;
  const text = typeof content === 'string' ? content : (content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n');
  let answer;
  if (text.includes('A2A_RAW_OUTPUT_LARGE')) answer = 'RAW_TEXT_PRESERVED\nMEDIA:/lab/workspace/a2a-large.bin';
  else if (text.includes('A2A_RAW_OUTPUT_REMOTE')) answer = 'RAW_TEXT_PRESERVED\nMEDIA:https://example.com/a2a-synthetic-file.png';
  else if (text.includes('A2A_RAW_OUTPUT_SMALL')) answer = 'RAW_TEXT_PRESERVED\nMEDIA:/lab/workspace/a2a-output.bin';
  else if (text.includes('A2A_RAW_ORDER')) {
    const first = text.indexOf('[A2A attachment 1: "first.png"]');
    const middle = text.indexOf('RAW_BETWEEN');
    const second = text.indexOf('[A2A attachment 2: "second.png"]');
    answer = first >= 0 && middle > first && second > middle ? 'RAW_ORDER_OK' : 'RAW_ORDER_BROKEN';
  } else return false;
  res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: answer }, 'stop'))}\n\n`);
  res.end('data: [DONE]\n\n'); return true;
}
