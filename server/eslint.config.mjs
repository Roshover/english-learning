// ESLint 9 flat config。
// 目标：只做「语法/明显错误」层面的检查，规则全部用官方的 recommended，方便新手阅读。
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // dist 是编译产物，node_modules 是依赖，seed 是生成的大词典数据，都不需要 lint
  // models/ 是本地模型与试点运行时（.gitignore 忽略、不入库），不参与 lint
  { ignores: ['dist/', 'node_modules/', 'seed/', 'models/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      // TypeScript 编译器自己会检查未定义变量，ESLint 的 no-undef 对 TS 只会误报。
      'no-undef': 'off',
    },
  }
);
