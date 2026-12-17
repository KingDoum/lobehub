// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { build, optimizeDeps, resolveConfig } from 'vite';
import { expect, it } from 'vitest';

import { sharedOptimizeDeps, sharedRendererPlugins } from './sharedRendererConfig';

it('initializes CJK markdown after pre-bundling with its own mdast version', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'markdown-prebundle-'));
  try {
    const modules = path.join(root, 'node_modules');
    const fixture = path.join(modules, 'markdown-fixture');
    await mkdir(fixture, { recursive: true });
    for (const name of ['unified', 'remark-cjk-friendly', 'mdast-util-to-markdown']) {
      await symlink(
        path.resolve(import.meta.dirname, '../../node_modules', name),
        path.join(modules, name),
      );
    }
    await writeFile(
      path.join(fixture, 'package.json'),
      JSON.stringify({ name: 'markdown-fixture', type: 'module', exports: './index.js' }),
    );
    await writeFile(
      path.join(fixture, 'index.js'),
      `import { unified } from 'unified';
import remarkCjkFriendly from 'remark-cjk-friendly';
export const createProcessor = () => unified().use(remarkCjkFriendly).freeze();`,
    );
    const config = await resolveConfig(
      {
        cacheDir: path.join(root, '.vite'),
        configFile: false,
        logLevel: 'silent',
        optimizeDeps: {
          exclude: sharedOptimizeDeps.exclude,
          include: ['markdown-fixture'],
          noDiscovery: true,
        },
        root,
      },
      'serve',
    );
    const metadata = await optimizeDeps(config, true);
    const { createProcessor } = await import(
      /* @vite-ignore */ pathToFileURL(metadata.optimized['markdown-fixture'].file).href
    );
    expect(createProcessor().data()).toMatchObject({
      toMarkdownExtensions: [
        {
          handlers: { emphasis: expect.any(Function), strong: expect.any(Function) },
        },
      ],
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it('renders mobile UI Markdown when the bundled serializer lacks the attention API', async () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const entry = path.join(root, 'node_modules/@lobehub/ui/es/hooks/useMarkdown/fixture.mjs');
  const output = await build({
    build: { lib: { entry, formats: ['es'] }, write: false },
    configFile: false,
    logLevel: 'silent',
    plugins: [
      ...sharedRendererPlugins({ platform: 'mobile' })
        .flat(Number.POSITIVE_INFINITY)
        .filter(
          (plugin) =>
            plugin &&
            typeof plugin === 'object' &&
            'name' in plugin &&
            plugin.name === 'lobe-ui-cjk-parse-only',
        ),
      {
        name: 'markdown-fixture',
        resolveId(id) {
          return id === entry ? entry : null;
        },
        load(id) {
          if (id === entry)
            return `import plugin from 'remark-cjk-friendly'; export default plugin;`;
        },
      },
    ],
    resolve: {
      alias: {
        'mdast-util-to-markdown': path.join(root, 'node_modules/mdast-util-to-markdown/index.js'),
      },
    },
    root,
  });
  const { default: plugin } = await import(
    /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from([output].flat()[0].output[0].code).toString('base64')}`
  );
  const processor = unified().use(remarkParse).use(plugin);
  expect(processor.parse('hello').children).toHaveLength(1);
  expect(processor.parse('中文**加粗**测试').children[0]).toMatchObject({
    children: [{ type: 'text' }, { type: 'strong' }, { type: 'text' }],
  });
  expect(processor.data()).not.toHaveProperty('toMarkdownExtensions');
});
