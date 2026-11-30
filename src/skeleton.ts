import { eraseGenerics, matchBrace, normalizeType, splitTopLevel } from './text';

export interface Param {
  name: string;
  /** 归一化后的 Java 类型，例如 int[]、List<List<Integer>> */
  type: string;
}

export interface Method {
  name: string;
  ret: string;
  params: Param[];
  isStatic: boolean;
}

export interface ClassInfo {
  name: string;
  methods: Method[];
  ctors: Param[][];
}

export interface Skeleton {
  /** 主类名，例如 Solution / MyStack */
  className: string;
  /** 'function'：只调用一个方法；'design'：按操作序列调用 */
  kind: 'function' | 'design';
  mainClass: ClassInfo;
  /** 文件中是否自己定义了这些结构体（用户解注释后为 true） */
  definesListNode: boolean;
  definesTreeNode: boolean;
  definesNode: boolean;
  /** 文件里声明的所有顶层类名 */
  classNames: string[];
}

const SUPPORT_CLASSES = new Set(['ListNode', 'TreeNode', 'Node', 'Employee', 'NestedInteger']);

export class SkeletonError extends Error {}

/**
 * 解析 Java 题解里的类与方法签名。
 * 输入应当是「已去掉注释」的代码区。
 */
export function parseSkeleton(code: string): Skeleton {
  const classes = collectTopLevelClasses(code);
  if (classes.length === 0) {
    throw new SkeletonError('没有在文件中找到类定义（需要 java 题解文件）。');
  }
  const classNames = classes.map((c) => c.name);
  const definesListNode = classNames.includes('ListNode');
  const definesTreeNode = classNames.includes('TreeNode');
  const definesNode = classNames.includes('Node');

  // 优先 Solution；否则取第一个「有方法或构造器」的普通类（设计题）。
  const solution = classes.find((c) => c.name === 'Solution');
  const candidate =
    solution ?? classes.find((c) => !SUPPORT_CLASSES.has(c.name) && (c.info.methods.length > 0 || c.info.ctors.length > 0));
  if (!candidate) {
    throw new SkeletonError('文件里没有可调用的方法（只有 ListNode/TreeNode 之类的结构体定义）。');
  }

  const kind: 'function' | 'design' = candidate.name === 'Solution' ? 'function' : 'design';
  if (kind === 'function' && candidate.info.methods.length === 0) {
    throw new SkeletonError(`类 ${candidate.name} 里没有找到 public 方法。`);
  }

  return {
    className: candidate.name,
    kind,
    mainClass: candidate.info,
    definesListNode,
    definesTreeNode,
    definesNode,
    classNames,
  };
}

interface RawClass {
  name: string;
  info: ClassInfo;
}

function collectTopLevelClasses(code: string): RawClass[] {
  const result: RawClass[] = [];
  const re = /\b(?:class|enum|interface)\s+([A-Za-z_$][\w$]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    const name = m[1];
    const braceStart = code.indexOf('{', m.index);
    if (braceStart === -1) {
      continue;
    }
    // 只接受顶层类：在该 `{` 之前不能有未闭合的结构
    if (!isTopLevel(code, m.index)) {
      continue;
    }
    const braceEnd = matchBrace(code, braceStart);
    if (braceEnd === -1) {
      continue;
    }
    const body = code.slice(braceStart + 1, braceEnd);
    result.push({ name, info: parseClassBody(name, body) });
    // 跳过整个类体，避免把内部类当成顶层类
    re.lastIndex = braceEnd;
  }
  return result;
}

function isTopLevel(code: string, index: number): boolean {
  let depth = 0;
  for (let i = 0; i < index; i++) {
    const c = code[i];
    if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
    }
  }
  return depth <= 0;
}

function parseClassBody(className: string, body: string): ClassInfo {
  const methods: Method[] = [];
  const ctors: Param[][] = [];
  let i = 0;
  let segmentStart = 0;
  let depth = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === '(' || c === '[') {
      depth++;
      i++;
      continue;
    }
    if (c === ')' || c === ']') {
      depth--;
      i++;
      continue;
    }
    if ((c === '{' || c === ';') && depth <= 0) {
      const header = body.slice(segmentStart, i).trim();
      if (c === '{') {
        const parsed = parseMemberHeader(className, header);
        if (parsed) {
          if (parsed.kind === 'method') {
            methods.push(parsed.method);
          } else {
            ctors.push(parsed.params);
          }
        }
        const end = matchBrace(body, i);
        i = end === -1 ? body.length : end + 1;
        segmentStart = i;
        depth = 0;
        continue;
      }
      // 字段/抽象方法：忽略
      i++;
      segmentStart = i;
      continue;
    }
    i++;
  }
  return { name: className, methods, ctors };
}

type MemberParse =
  | { kind: 'method'; method: Method; params: Param[] }
  | { kind: 'ctor'; params: Param[] };

function parseMemberHeader(className: string, header: string): MemberParse | null {
  if (!header || header.includes(' class ') || /\bclass\s+\w+\s*$/.test(header)) {
    return null;
  }
  // 找到参数列表的左括号（从末尾找，header 以 ')' 结束）
  const close = header.lastIndexOf(')');
  if (close === -1) {
    return null;
  }
  let depth = 0;
  let open = -1;
  for (let i = close; i >= 0; i--) {
    if (header[i] === ')') {
      depth++;
    } else if (header[i] === '(') {
      depth--;
      if (depth === 0) {
        open = i;
        break;
      }
    }
  }
  if (open === -1) {
    return null;
  }
  const before = header.slice(0, open).trim();
  const paramsText = header.slice(open + 1, close);
  // 形如 public static int[] twoSum / public MyStack / MyStack
  const nameMatch = /([A-Za-z_$][\w$]*)\s*$/.exec(before);
  if (!nameMatch) {
    return null;
  }
  const name = nameMatch[1];
  const prefix = before.slice(0, nameMatch.index).trim();
  const modifiers = /^(?:(?:public|protected|private|static|final|synchronized|abstract|native|default|strictfp)\s+)*/.exec(prefix)?.[0] ?? '';
  const ret = prefix.slice(modifiers.length).trim();
  const params = parseParams(paramsText);
  const isStatic = /\bstatic\b/.test(modifiers);

  if (!ret || name === className) {
    // 构造器（或前缀只有修饰符）
    return { kind: 'ctor', params };
  }
  if (name === 'main') {
    return null;
  }
  return { kind: 'method', method: { name, ret: normalizeType(ret), params, isStatic }, params };
}

export function parseParams(text: string): Param[] {
  const params: Param[] = [];
  for (const piece of splitTopLevel(text, ',')) {
    // 去掉注解与 final
    const p = piece
      .replace(/@\w+(\([^)]*\))?/g, '')
      .replace(/\bfinal\b/g, '')
      .trim();
    if (!p) {
      continue;
    }
    // C 风格数组：int nums[] / int nums[][]
    const cStyle = /^(.*?)\s+([A-Za-z_$][\w$]*)\s*((?:\[\s*\])+)$/.exec(p);
    if (cStyle) {
      params.push({
        name: cStyle[2],
        type: normalizeType(cStyle[1]) + cStyle[3].replace(/\s+/g, ''),
      });
      continue;
    }
    const m = /^(.+?)\s+([A-Za-z_$][\w$]*)$/.exec(p);
    if (!m) {
      continue;
    }
    params.push({ name: m[2], type: normalizeType(m[1]) });
  }
  return params;
}

/** 判断类是否有泛型方法等无法解析的情况时给出提示用的辅助。 */
export function describeMethod(m: Method): string {
  return `${m.ret} ${m.name}(${m.params.map((p) => `${p.type} ${p.name}`).join(', ')})`;
}

export function isListLike(type: string): boolean {
  return /^(?:java\.util\.)?(?:List|ArrayList|LinkedList|Collection|Iterable)</.test(eraseGenerics(type));
}
