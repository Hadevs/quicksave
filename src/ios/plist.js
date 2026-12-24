/**
 * Reads the old text format of property lists, the one `simctl listapps` prints:
 * { "com.example.app" = { Path = "/a/b"; Tags = ( one, two ); Hash = <0a1b>; }; }
 * @param {string} text @returns {any}
 */
export function parsePlist(text) {
  let at = 0;
  const value = parse();
  return value;

  function space() {
    while (at < text.length && /\s/.test(text[at])) at++;
  }
  /** @param {string} char */
  function skip(char) {
    space();
    if (text[at] !== char) throw new SyntaxError(`expected ${char} at ${at}, found ${text.slice(at, at + 20)}`);
    at++;
  }
  /** @returns {any} */
  function parse() {
    space();
    if (text[at] === '{') return dictionary();
    if (text[at] === '(') return list();
    if (text[at] === '<') {
      const end = text.indexOf('>', at);
      const hex = text.slice(at + 1, end).replace(/\s/g, '');
      at = end + 1;
      return Buffer.from(hex, 'hex');
    }
    return string();
  }
  function dictionary() {
    /** @type {Record<string, any>} */ const result = Object.create(null);
    for (skip('{'), space(); text[at] !== '}'; space()) {
      const key = string();
      skip('=');
      result[key] = parse();
      skip(';');
    }
    at++;
    return result;
  }
  function list() {
    const result = [];
    for (skip('('), space(); text[at] !== ')'; space()) {
      result.push(parse());
      space();
      if (text[at] === ',') at++;
    }
    at++;
    return result;
  }
  function string() {
    if (text[at] !== '"') {
      const word = /^[^\s;,(){}<>="]+/.exec(text.slice(at, at + 1000));
      if (!word) throw new SyntaxError(`expected a value at ${at}, found ${text.slice(at, at + 20)}`);
      at += word[0].length;
      return word[0];
    }
    let result = '';
    for (at++; text[at] !== '"'; at++) {
      if (at >= text.length) throw new SyntaxError('the text ends inside a string');
      if (text[at] !== '\\') {
        result += text[at];
        continue;
      }
      const code = /^\\(?:U([0-9a-fA-F]{4})|([0-7]{3}))/.exec(text.slice(at, at + 6));
      if (code) {
        result += String.fromCharCode(code[1] ? parseInt(code[1], 16) : parseInt(code[2], 8));
        at += code[0].length - 1;
      } else {
        at++;
        result += { n: '\n', t: '\t', r: '\r' }[text[at]] ?? text[at];
      }
    }
    at++;
    return result;
  }
}
