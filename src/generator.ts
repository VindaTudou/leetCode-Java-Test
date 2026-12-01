import type { JsonValue, TestCase } from './examples';
import { emitLiteral, parseJavaType, UnsupportedTypeError } from './javatype';
import type { Method, Param, Skeleton } from './skeleton';

export class GeneratorError extends Error {}

export interface GeneratedSupport {
  fileName: string;
  content: string;
}

export interface GenerateResult {
  runnerFileName: string;
  runnerSource: string;
  /** __Lc.java（打印/构造辅助） */
  helper: GeneratedSupport;
  /** ListNode.java / TreeNode.java（用户没定义时生成） */
  supportFiles: GeneratedSupport[];
  needsList: boolean;
  needsTree: boolean;
}

export interface GenerateInput {
  skeleton: Skeleton;
  testCase: TestCase;
  definesListNode: boolean;
  definesTreeNode: boolean;
  /** 题解文件所在的 package；有包名时生成的类也放进同一个包 */
  packageName?: string;
}

const RUNNER_CLASS = '__LcRunner';

export function generateRunner(input: GenerateInput): GenerateResult {
  const { skeleton, testCase } = input;
  const needsList = usesType(skeleton, 'ListNode');
  const needsTree = usesType(skeleton, 'TreeNode');

  const body =
    skeleton.kind === 'function' ? generateFunctionBody(skeleton, testCase) : generateDesignBody(skeleton, testCase);

  const pkgLine = input.packageName ? `package ${input.packageName};` : '';
  const runnerSource = [
    '// 本文件由 LeetCode Java Debugger 自动生成，每次运行前会覆盖，请勿手工修改。',
    ...(pkgLine ? [pkgLine, ''] : []),
    'import java.util.*;',
    '',
    `public class ${RUNNER_CLASS} {`,
    '    public static void main(String[] __appArgs) throws Exception {',
    body,
    '    }',
    '}',
    '',
  ].join('\n');

  const hasMain = skeleton.mainClass.methods.some((m) => m.name === 'main');

  const helper = {
    fileName: '__Lc.java',
    content: helperSource(
      {
        list: needsList && !input.definesListNode ? true : needsList,
        tree: needsTree && !input.definesTreeNode ? true : needsTree,
      },
      input.packageName,
    ),
  };

  const supportFiles: GeneratedSupport[] = [];
  if (needsList && !input.definesListNode) {
    supportFiles.push({ fileName: 'ListNode.java', content: withPackage(LIST_NODE_SOURCE, input.packageName) });
  }
  if (needsTree && !input.definesTreeNode) {
    supportFiles.push({ fileName: 'TreeNode.java', content: withPackage(TREE_NODE_SOURCE, input.packageName) });
  }
  if (hasMain) {
    // 用户自己在 Solution 里写了 main：不影响，我们的 runner 是另一个类
  }

  return { runnerFileName: `${RUNNER_CLASS}.java`, runnerSource, helper, supportFiles, needsList, needsTree };
}

function generateFunctionBody(skeleton: Skeleton, testCase: TestCase): string {
  const method = pickSolutionMethod(skeleton);
  const args = testCase.args;
  if (args.length !== method.params.length) {
    throw new GeneratorError(
      `参数个数不匹配：方法 ${method.name} 需要 ${method.params.length} 个参数，用例解析出 ${args.length} 个。`,
    );
  }
  const lines: string[] = [];
  const decls: string[] = [];
  method.params.forEach((p, i) => {
    decls.push(`        ${p.type} ${p.name} = ${literalFor(p, args[i])};`);
  });
  const callArgs = method.params.map((p) => p.name).join(', ');
  const target = method.isStatic ? `${skeleton.className}.${method.name}` : `__sol.${method.name}`;
  if (!method.isStatic) {
    lines.push(`        ${skeleton.className} __sol = new ${skeleton.className}();`);
  }
  lines.push(...decls);
  lines.push('        long __t0 = System.nanoTime();');
  const retType = method.ret;
  const isVoid = retType === 'void';
  if (isVoid) {
    lines.push(`        ${target}(${callArgs});`);
    lines.push('        long __t1 = System.nanoTime();');
    // 就地修改题：打印第一个参数
    const printTarget = method.params.length > 0 ? method.params[0].name : 'null';
    lines.push(`        System.out.println("__LC_OUTPUT__ " + __Lc.fmt(${printTarget}));`);
  } else {
    lines.push(`        Object __ret = ${target}(${callArgs});`);
    lines.push('        long __t1 = System.nanoTime();');
    lines.push('        System.out.println("__LC_OUTPUT__ " + __Lc.fmt(__ret));');
  }
  lines.push('        System.out.printf("__LC_TIME__ %.3f%n", (__t1 - __t0) / 1e6);');
  return lines.join('\n');
}

function generateDesignBody(skeleton: Skeleton, testCase: TestCase): string {
  const [opsRaw, argsRaw] = testCase.args;
  if (!Array.isArray(opsRaw) || !Array.isArray(argsRaw)) {
    throw new GeneratorError('设计题需要「操作名数组 + 参数数组」两行测试用例。');
  }
  const ops = opsRaw as string[];
  const argRows = argsRaw as JsonValue[][];
  if (ops.length !== argRows.length) {
    throw new GeneratorError(`操作数（${ops.length}）与参数行数（${argRows.length}）不一致。`);
  }
  const lines: string[] = [];
  const cls = skeleton.className;
  const ctorArgs = argRows[0] ?? [];
  const ctor = matchCtor(skeleton, ctorArgs.length);
  const ctorCall = ctorArgs.map((v, i) => literalFor(ctor.params[i], v)).join(', ');
  lines.push(`        ${cls} __obj = new ${cls}(${ctorCall});`);
  lines.push('        java.util.List<Object> __out = new java.util.ArrayList<Object>();');
  lines.push('        __out.add(null);');
  for (let i = 1; i < ops.length; i++) {
    const op = ops[i];
    const row = argRows[i] ?? [];
    const method = skeleton.mainClass.methods.find((m) => m.name === op);
    if (!method) {
      const available = skeleton.mainClass.methods.map((m) => m.name).join(', ');
      throw new GeneratorError(`测试用例里的操作 ${op} 在类 ${cls} 中不存在（可用：${available}）。`);
    }
    if (method.params.length !== row.length) {
      throw new GeneratorError(`操作 ${op} 需要 ${method.params.length} 个参数，用例里是 ${row.length} 个。`);
    }
    const call = row.map((v, k) => literalFor(method.params[k], v)).join(', ');
    if (method.ret === 'void') {
      lines.push(`        __obj.${op}(${call});`);
      lines.push('        __out.add(null);');
    } else {
      lines.push(`        ${method.ret} __ret${i} = __obj.${op}(${call});`);
      lines.push(`        __out.add(__ret${i});`);
    }
  }
  lines.push('        System.out.println("__LC_OUTPUT__ " + __Lc.fmt(__out));');
  return lines.join('\n');
}

function matchCtor(skeleton: Skeleton, count: number): { params: Param[] } {
  const candidates = skeleton.mainClass.ctors;
  if (candidates.length === 0) {
    if (count === 0) {
      return { params: [] };
    }
    throw new GeneratorError(`类 ${skeleton.className} 没有构造函数，但用例给了 ${count} 个构造参数。`);
  }
  const exact = candidates.find((c) => c.length === count);
  if (!exact) {
    throw new GeneratorError(`类 ${skeleton.className} 的构造函数需要 ${candidates[0].length} 个参数，用例里是 ${count} 个。`);
  }
  return { params: exact };
}

function literalFor(param: Param, value: JsonValue): string {
  try {
    return emitLiteral(parseJavaType(param.type), value);
  } catch (error) {
    const message = error instanceof UnsupportedTypeError ? error.message : String(error);
    throw new GeneratorError(`参数 ${param.name}（${param.type}）无法转换：${message}`);
  }
}

/** Solution 类：取第一个非 main 的 public 方法。 */
export function pickSolutionMethod(skeleton: Skeleton): Method {
  const methods = skeleton.mainClass.methods.filter((m) => m.name !== 'main');
  if (methods.length === 0) {
    throw new GeneratorError(`类 ${skeleton.className} 里没有可调用的方法。`);
  }
  if (methods.length > 1) {
    // 优先取参数最少的那个（LeetCode 模板通常只有一个）
    return methods.sort((a, b) => a.params.length - b.params.length)[0];
  }
  return methods[0];
}

function usesType(skeleton: Skeleton, typeName: string): boolean {
  const all: string[] = [];
  for (const m of skeleton.mainClass.methods) {
    all.push(m.ret, ...m.params.map((p) => p.type));
  }
  for (const c of skeleton.mainClass.ctors) {
    all.push(...c.map((p) => p.type));
  }
  return all.some((t) => t.includes(typeName));
}

const LIST_NODE_SOURCE = `// 由 LeetCode Java Debugger 生成：用户文件里没有 ListNode 定义时补齐。
// toString() 让调试器的变量面板/内联提示直接显示 [1,2,3]，而不是 ListNode@1a2b3c。
class ListNode {
    int val;
    ListNode next;

    ListNode() {
    }

    ListNode(int val) {
        this.val = val;
    }

    ListNode(int val, ListNode next) {
        this.val = val;
        this.next = next;
    }

    @Override
    public String toString() {
        StringBuilder sb = new StringBuilder("[");
        ListNode cur = this;
        int guard = 0;
        while (cur != null) {
            if (guard++ > 200) {
                sb.append(",...");
                break;
            }
            if (sb.length() > 1) {
                sb.append(",");
            }
            sb.append(cur.val);
            cur = cur.next;
        }
        return sb.append("]").toString();
    }
}
`;

const TREE_NODE_SOURCE = `// 由 LeetCode Java Debugger 生成：用户文件里没有 TreeNode 定义时补齐。
// toString() 让调试器的变量面板/内联提示直接显示 [4,2,7,1,3,6,9]。
import java.util.*;

class TreeNode {
    int val;
    TreeNode left;
    TreeNode right;

    TreeNode() {
    }

    TreeNode(int val) {
        this.val = val;
    }

    TreeNode(int val, TreeNode left, TreeNode right) {
        this.val = val;
        this.left = left;
        this.right = right;
    }

    @Override
    public String toString() {
        List<String> out = new ArrayList<String>();
        java.util.LinkedList<TreeNode> queue = new java.util.LinkedList<TreeNode>();
        queue.add(this);
        int guard = 0;
        while (!queue.isEmpty() && guard++ < 5000) {
            TreeNode node = queue.poll();
            if (node == null) {
                out.add("null");
                continue;
            }
            out.add(String.valueOf(node.val));
            queue.add(node.left);
            queue.add(node.right);
        }
        int end = out.size();
        while (end > 0 && "null".equals(out.get(end - 1))) {
            end--;
        }
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < end; i++) {
            if (i > 0) {
                sb.append(",");
            }
            sb.append(out.get(i));
        }
        return sb.append("]").toString();
    }
}
`;

function withPackage(source: string, packageName?: string): string {
  if (!packageName) {
    return source;
  }
  // 注释行之后紧接着插入 package 声明（Java 里 package 必须在其它声明之前）
  const lines = source.split('\n');
  let insertAt = 0;
  while (insertAt < lines.length && lines[insertAt].startsWith('//')) {
    insertAt++;
  }
  lines.splice(insertAt, 0, `package ${packageName};`, '');
  return lines.join('\n');
}

function helperSource(opts: { list: boolean; tree: boolean }, packageName?: string): string {
  const parts: string[] = [];
  parts.push('// 由 LeetCode Java Debugger 生成：构造链表/树，并按 LeetCode 的格式打印结果。');
  if (packageName) {
    parts.push(`package ${packageName};`);
    parts.push('');
  }
  parts.push('import java.util.*;');
  parts.push('');
  parts.push('class __Lc {');

  parts.push(`    static String fmt(Object o) {
        if (o == null) {
            return "null";
        }
        if (o instanceof String) {
            return "\\"" + o + "\\"";
        }
        if (o instanceof Character) {
            return "\\"" + o + "\\"";
        }
        if (o instanceof Boolean || o instanceof Number) {
            return String.valueOf(o);
        }
        if (o.getClass().isArray()) {
            StringBuilder sb = new StringBuilder("[");
            int n = java.lang.reflect.Array.getLength(o);
            for (int i = 0; i < n; i++) {
                if (i > 0) {
                    sb.append(",");
                }
                sb.append(fmt(java.lang.reflect.Array.get(o, i)));
            }
            return sb.append("]").toString();
        }
        if (o instanceof Collection) {
            StringBuilder sb = new StringBuilder("[");
            boolean first = true;
            for (Object item : (Collection<?>) o) {
                if (!first) {
                    sb.append(",");
                }
                first = false;
                sb.append(fmt(item));
            }
            return sb.append("]").toString();
        }`);

  if (opts.list) {
    parts.push(`        if (o instanceof ListNode) {
            return listToString((ListNode) o);
        }`);
  }
  if (opts.tree) {
    parts.push(`        if (o instanceof TreeNode) {
            return treeToString((TreeNode) o);
        }`);
  }
  parts.push(`        return String.valueOf(o);
    }`);

  if (opts.list) {
    parts.push(`    static ListNode list(int[] vals) {
        ListNode dummy = new ListNode(0);
        ListNode cur = dummy;
        for (int v : vals) {
            cur.next = new ListNode(v);
            cur = cur.next;
        }
        return dummy.next;
    }

    static String listToString(ListNode head) {
        StringBuilder sb = new StringBuilder("[");
        boolean first = true;
        ListNode cur = head;
        while (cur != null) {
            if (!first) {
                sb.append(",");
            }
            first = false;
            sb.append(cur.val);
            cur = cur.next;
        }
        return sb.append("]").toString();
    }`);
  }

  if (opts.tree) {
    parts.push(`    static TreeNode tree(Integer[] vals) {
        if (vals == null || vals.length == 0 || vals[0] == null) {
            return null;
        }
        TreeNode root = new TreeNode(vals[0]);
        java.util.ArrayDeque<TreeNode> queue = new java.util.ArrayDeque<>();
        queue.add(root);
        int i = 1;
        while (!queue.isEmpty() && i < vals.length) {
            TreeNode cur = queue.poll();
            if (i < vals.length) {
                if (vals[i] != null) {
                    cur.left = new TreeNode(vals[i]);
                    queue.add(cur.left);
                }
                i++;
            }
            if (i < vals.length) {
                if (vals[i] != null) {
                    cur.right = new TreeNode(vals[i]);
                    queue.add(cur.right);
                }
                i++;
            }
        }
        return root;
    }

    static String treeToString(TreeNode root) {
        if (root == null) {
            return "[]";
        }
        List<String> out = new ArrayList<>();
        java.util.LinkedList<TreeNode> queue = new java.util.LinkedList<>();
        queue.add(root);
        while (!queue.isEmpty()) {
            TreeNode node = queue.poll();
            if (node == null) {
                out.add("null");
                continue;
            }
            out.add(String.valueOf(node.val));
            queue.add(node.left);
            queue.add(node.right);
        }
        int end = out.size();
        while (end > 0 && "null".equals(out.get(end - 1))) {
            end--;
        }
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < end; i++) {
            if (i > 0) {
                sb.append(",");
            }
            sb.append(out.get(i));
        }
        return sb.append("]").toString();
    }`);
  }

  parts.push('}');
  parts.push('');
  return parts.join('\n');
}
