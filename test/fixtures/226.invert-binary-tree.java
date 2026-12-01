/*
 * @lc app=leetcode.cn id=226 lang=java
 *
 * [226] 翻转二叉树
 *
 * Testcase Example:  [4,2,7,1,3,6,9]
 *
 * 翻转一棵二叉树。
 *
 * 示例:
 * 输入: root = [4,2,7,1,3,6,9]
 * 输出: [4,7,2,9,6,3,1]
 */
// @lc code=start
class Solution {
    public TreeNode invertTree(TreeNode root) {
        if (root == null) {
            return null;
        }
        TreeNode temp = root.left;
        root.left = root.right;
        root.right = temp;
        invertTree(root.left);
        invertTree(root.right);
        return root;
    }
}
// @lc code=end
