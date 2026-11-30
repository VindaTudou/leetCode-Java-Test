import type { JsonValue } from './examples';
import { eraseGenerics, normalizeType } from './text';

export type TypeNode =
  | { k: 'prim'; name: 'int' | 'long' | 'double' | 'float' | 'short' | 'byte' | 'boolean' }
  | { k: 'string' }
  | { k: 'char' }
  | { k: 'array'; elem: TypeNode }
  | { k: 'list'; elem: TypeNode }
  | { k: 'object'; name: string };

const PRIMS = new Set(['int', 'long', 'double', 'float', 'short', 'byte', 'boolean']);
const WRAPPERS: Record<string, string> = {
  Integer: 'int',
  Long: 'long',
  Double: 'double',
  Float: 'float',
  Short: 'short',
  Byte: 'byte',
  Boolean: 'boolean',
  Character: 'char',
};

export function parseJavaType(type: string): TypeNode {
  const t = normalizeType(type).replace(/^java\.lang\./, '');
  if (!t) {
    return { k: 'object', name: '' };
  }
  if (t.endsWith('[]')) {
    return { k: 'array', elem: parseJavaType(t.slice(0, -2)) };
  }
  if (PRIMS.has(t)) {
    return { k: 'prim', name: t as 'int' };
  }
  if (t in WRAPPERS) {
    const w = WRAPPERS[t];
    return w === 'char' ? { k: 'char' } : { k: 'prim', name: w as 'int' };
  }
  if (t === 'String' || t === 'CharSequence') {
    return { k: 'string' };
  }
  const erased = eraseGenerics(t);
  if (/^(?:java\.util\.)?(?:List|ArrayList|LinkedList|Collection|Iterable|Set|HashSet|Queue|Deque)$/.test(erased)) {
    const inner = t.slice(t.indexOf('<') + 1, t.lastIndexOf('>'));
    return { k: 'list', elem: inner ? parseJavaType(inner) : { k: 'object', name: 'Object' } };
  }
  return { k: 'object', name: t };
}

/** 生成用于泛型的 Java 类型名（char -> Character，其余尽量原样）。 */
export function javaTypeName(node: TypeNode): string {
  switch (node.k) {
    case 'prim':
      return node.name;
    case 'string':
      return 'String';
    case 'char':
      return 'Character';
    case 'array':
      return `${javaTypeName(node.elem)}[]`;
    case 'list':
      return `List<${javaTypeName(node.elem)}>`;
    default:
      return node.name;
  }
}

export class UnsupportedTypeError extends Error {}

/** 把 JSON 值转成 Java 字面量表达式。 */
export function emitLiteral(node: TypeNode, value: JsonValue, indent = 0): string {
  if (value === null) {
    switch (node.k) {
      case 'prim':
        throw new UnsupportedTypeError(`基本类型 ${node.name} 不能为 null`);
      default:
        return 'null';
    }
  }
  switch (node.k) {
    case 'prim':
      return emitPrim(node.name, value);
    case 'string':
      if (typeof value !== 'string') {
        throw new UnsupportedTypeError(`期望字符串，实际是 ${JSON.stringify(value)}`);
      }
      return quote(value);
    case 'char':
      if (typeof value === 'string' && value.length >= 1) {
        return `'${escapeChar(value[0])}'`;
      }
      throw new UnsupportedTypeError(`期望字符，实际是 ${JSON.stringify(value)}`);
    case 'array': {
      if (typeof value === 'string' && node.elem.k === 'char') {
        // 兼容 char[] 直接给 "hello" 的情况
        return `new char[]{${[...value].map((c) => `'${escapeChar(c)}'`).join(', ')}}`;
      }
      if (!Array.isArray(value)) {
        throw new UnsupportedTypeError(`期望数组，实际是 ${JSON.stringify(value)}`);
      }
      const items = value.map((v) => emitLiteral(node.elem, v, indent));
      const pad = items.length > 12 ? '\n' + '    '.repeat(indent + 1) + items.join(',\n' + '    '.repeat(indent + 1)) + '\n' + '    '.repeat(indent) : items.join(', ');
      return `new ${javaTypeName(node.elem)}[]{${pad}}`;
    }
    case 'list': {
      const elems = Array.isArray(value) ? value : [value];
      const typeName = javaTypeName(node.elem);
      if (elems.length === 0) {
        return `new java.util.ArrayList<${typeName}>()`;
      }
      const items = elems.map((v) => emitLiteral(node.elem, v, indent));
      const inner = items.length > 8 ? '\n' + '    '.repeat(indent + 1) + items.join(',\n' + '    '.repeat(indent + 1)) + '\n' + '    '.repeat(indent) : items.join(', ');
      return `new java.util.ArrayList<${typeName}>(java.util.Arrays.asList(${inner}))`;
    }
    case 'object': {
      if (node.name === 'ListNode') {
        if (!Array.isArray(value)) {
          throw new UnsupportedTypeError('ListNode 参数需要是数组');
        }
        const nums = value.map((v) => (v === null ? '0' : String(v)));
        return `__Lc.list(new int[]{${nums.join(', ')}})`;
      }
      if (node.name === 'TreeNode') {
        if (!Array.isArray(value)) {
          throw new UnsupportedTypeError('TreeNode 参数需要是数组');
        }
        const nums = value.map((v) => (v === null ? 'null' : String(v)));
        return `__Lc.tree(new Integer[]{${nums.join(', ')}})`;
      }
      throw new UnsupportedTypeError(`暂不支持的类型：${node.name}`);
    }
  }
}

function emitPrim(name: string, value: JsonValue): string {
  switch (name) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        throw new UnsupportedTypeError(`期望 boolean，实际是 ${JSON.stringify(value)}`);
      }
      return value ? 'true' : 'false';
    case 'float':
      return `${Number(value)}f`;
    case 'long':
      return `${Math.trunc(Number(value))}L`;
    case 'double':
      return formatDouble(Number(value));
    default:
      return String(Math.trunc(Number(value)));
  }
}

function formatDouble(n: number): string {
  if (!Number.isFinite(n)) {
    return '0.0';
  }
  return Number.isInteger(n) ? `${n}.0` : String(n);
}

export function quote(s: string): string {
  const escaped = s
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

function escapeChar(c: string): string {
  switch (c) {
    case '\\':
      return '\\\\';
    case "'":
      return "\\'";
    case '\n':
      return '\\n';
    case '\r':
      return '\\r';
    case '\t':
      return '\\t';
    default:
      return c;
  }
}

/** 输出该类型的零值字面量（用于设计题里的空参数占位）。 */
export function zeroLiteral(node: TypeNode): string {
  switch (node.k) {
    case 'prim':
      return node.name === 'boolean' ? 'false' : `${node.name === 'long' ? '0L' : node.name === 'double' ? '0.0' : node.name === 'float' ? '0.0f' : '0'}`;
    case 'string':
      return '""';
    case 'char':
      return "'\\0'";
    default:
      return 'null';
  }
}
