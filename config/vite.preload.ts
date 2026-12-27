import { builtinModules } from 'module'
import { defineConfig } from 'vite'
import path from 'path';
import pkgJSON from '../package.json'

export default defineConfig({
	// 整个配置文件的根目录
	root: __dirname,
	build: {
		outDir: '../app/preload',
		emptyOutDir: true,
		minify: process.env./* from mode option */NODE_ENV === 'production' || false,
		sourcemap: process.env.NODE_ENV === 'development',
		lib: {
			entry: '../src/preload/index.js',
			formats: ['cjs'],
			fileName: () => '[name].cjs',
		},
		rolldownOptions: {
			external: [
				'electron',
				...builtinModules,
				// @ts-ignore
				...Object.keys(pkgJSON.dependencies || {}),
			],
		},
	},
	resolve: {
		extensions: ['.ts', '.js'],
		alias: {
			'@common': path.resolve(__dirname, '../src/common'),
		},
	},
	define: {
		buildInfo: process.env.buildInfo, // 需要在执行 vite 之前通过编译脚本注入 buildInfo
	},
})
