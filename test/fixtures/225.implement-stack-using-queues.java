/*
 * @lc app=leetcode.cn id=225 lang=java
 *
 * [225] 用队列实现栈
 *
 * Testcase Example:  ["MyStack","push","push","top","pop","empty"]\n[[],[1],[2],[],[],[]]
 *
 * 使用队列实现栈的下列操作：
 *
 * push(x) -- 元素 x 入栈
 * pop() -- 移除栈顶元素
 * top() -- 获取栈顶元素
 * empty() -- 返回栈是否为空
 *
 * 示例:
 * 输入:
 * ["MyStack", "push", "push", "top", "pop", "empty"]
 * [[], [1], [2], [], [], []]
 * 输出:
 * [null, null, null, 2, 2, false]
 */
// @lc code=start
class MyStack {

    private java.util.Deque<Integer> queue = new java.util.ArrayDeque<>();

    public MyStack() {

    }

    public void push(int x) {
        queue.addLast(x);
    }

    public int pop() {
        return queue.pollLast();
    }

    public int top() {
        return queue.peekLast();
    }

    public boolean empty() {
        return queue.isEmpty();
    }
}
// @lc code=end
