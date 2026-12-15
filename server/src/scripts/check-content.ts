/**
 * 内容自检（只校验 content/*.json，不连接数据库、不修改任何文件）。
 *
 * 用法：
 *   cd server && npm run check:content
 *   或在仓库根：node tools/check-content.mjs   （薄包装，走同一套规则）
 *
 * 退出码：0 = 通过；1 = 有错误。提醒（warning）不会让退出码变成 1。
 */

import {
  checkContent,
  formatContentIssue,
  REPO_ROOT,
  type ContentStats,
  type ContentWarning,
} from '../content/loader.js';

function printStats(stats: ContentStats): void {
  console.log(`[check] 内容位置：${REPO_ROOT}/content`);
  console.log('[check] 内容统计：');
  console.log(`  分类数        ${stats.categories}`);
  console.log(`  场景数        ${stats.scenes}`);
  console.log(`  词汇数        ${stats.vocabulary}`);
  console.log(`  对话行数      ${stats.dialogueLines}（不含分节标题）`);
  console.log(`  句型数        ${stats.patterns}`);
  console.log(`  例句数        ${stats.patternExamples}`);
  console.log(`  词库词数      ${stats.glossaryWords}`);
  console.log(`  常用词数      ${stats.commonWords}`);
}

function printWarnings(warnings: ContentWarning[]): void {
  if (warnings.length === 0) {
    return;
  }
  console.warn(`[check] 提醒（${warnings.length} 条，不影响通过）：`);
  for (const warning of warnings) {
    console.warn('  ' + formatContentIssue(warning, 'warning'));
  }
}

const result = checkContent();

printWarnings(result.warnings);

if (!result.ok) {
  console.error(`\n[check] 发现 ${result.errors.length} 个错误，请修复后再提交：`);
  for (const error of result.errors) {
    console.error('  ' + formatContentIssue(error, 'error'));
  }
  console.error('');
  process.exit(1);
}

if (result.stats !== undefined) {
  printStats(result.stats);
}
if (result.hash !== undefined) {
  console.log(`[check] 内容 hash：${result.hash}`);
}
console.log(
  `\n✓ 内容检查通过${result.warnings.length > 0 ? `（有 ${result.warnings.length} 条提醒）` : ''}。\n`
);
