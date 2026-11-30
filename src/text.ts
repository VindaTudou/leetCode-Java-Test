/**
 * 轻量文本工具：去除注释、括号配对、顶层切分。
 * 这些函数被解析器复用，尽量保持「不依赖词法分析器」的简单实现。
 */

/** 把注释内容替换为空格（保留换行与字符串字面量），便于用正则做结构分析。 */
export function stripComments(src: string): string {
  const out: string[] = [];
  let i = 0;
  const n = src.length;
  type State = 'code' | 'line' | 'block' | 'string' | 'char' | 'textblock';
  let state: State = 'code';
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (state === 'code') {
      if (c === '/' && next === '/') {
        state = 'line';
        out.push('  ');
        i += 2;
        continue;
      }
      if (c === '/' && next === '*') {
        state = 'block';
        out.push('  ');
        i += 2;
        continue;
      }
      if (c === '"' && src.startsWith('"""', i)) {
        state = 'textblock';
        out.push('"""');
        i += 3;
        continue;
      }
      if (c === '"') {
        state = 'string';
        out.push(c);
        i++;
        continue;
      }
      if (c === "'") {
        state = 'char';
        out.push(c);
        i++;
        continue;
      }
      out.push(c);
      i++;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out.push('\n');
      } else {
        out.push(' ');
      }
      i++;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && next === '/') {
        state = 'code';
        out.push('  ');
        i += 2;
        continue;
      }
      out.push(c === '\n' ? '\n' : ' ');
      i++;
      continue;
    }
    // string / char / textblock：原样保留，处理转义
    if (c === '\\') {
      out.push(c);
      if (i + 1 < n) {
        out.push(src[i + 1]);
      }
      i += 2;
      continue;
    }
    if (state === 'string' && c === '"') {
      state = 'code';
    } else if (state === 'char' && c === "'") {
      state = 'code';
    } else if (state === 'textblock' && src.startsWith('"""', i)) {
      state = 'code';
      out.push('"""');
      i += 3;
      continue;
    }
    out.push(c);
    i++;
  }
  return out.join('');
}

/** 从 start（指向 '{'）开始找配对的 '}'，返回 '}' 的下标；找不到返回 -1。 */
export function matchBrace(src: string, start: number): number {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * 在 depth 0 处按分隔符切分（分隔符不会出现在 <> [] () 内部）。
 * 用于参数列表、顶层逗号切分。
 */
export function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let angle = 0;
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') {
      depth++;
    } else if (c === ')' || c === ']' || c === '}') {
      depth--;
    } else if (c === '<') {
      angle++;
    } else if (c === '>') {
      angle = Math.max(0, angle - 1);
    }
    if (c === sep && depth === 0 && angle === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

/** 归一化 Java 类型：去掉所有空白。 */
export function normalizeType(type: string): string {
  return type.replace(/\s+/g, '');
}

/** 去掉泛型，用于判断原始类型：List<Integer> -> List */
export function eraseGenerics(type: string): string {
  let out = '';
  let angle = 0;
  for (const c of type) {
    if (c === '<') {
      angle++;
    } else if (c === '>') {
      angle--;
    } else if (angle === 0) {
      out += c;
    }
  }
  return out;
}
