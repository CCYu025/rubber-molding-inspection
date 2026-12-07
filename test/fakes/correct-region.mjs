// 3.6 期：「更正」字樣只允許出現在標記區段（3.6-correct:begin／3.6-correct:end）內。
// outsideCorrect(text)：把標記區段拿掉後的文字（JS 與 HTML 註解標記都認得）。標記不成對時丟錯。
export function outsideCorrect(text) {
  const re = /(?:\/\*|<!--)\s*3\.6-correct:begin\s*(?:\*\/|-->)[\s\S]*?(?:\/\*|<!--)\s*3\.6-correct:end\s*(?:\*\/|-->)/g;
  const out = text.replace(re, '');
  const begins = (text.match(/3\.6-correct:begin/g) || []).length;
  const ends = (text.match(/3\.6-correct:end/g) || []).length;
  if (begins !== ends) throw new Error('3.6-correct 標記不成對：begin ' + begins + '、end ' + ends);
  if (/3\.6-correct:/.test(out)) throw new Error('3.6-correct 標記交錯或巢狀');
  return out;
}
