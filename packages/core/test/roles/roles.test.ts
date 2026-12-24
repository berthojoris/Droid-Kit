import { describe, expect, it } from 'vitest';

import {
  OMX_ROLE_RECORDS,
  READ_ONLY_ROLES,
  ROLE_CATALOG,
  RoleCatalogError,
  WRITE_TOOLS,
  assertRoleCatalogParity,
  droidCatalogSchema,
  findDroidRole,
  parseDroidMarkdown,
  renderDroidMarkdown,
  resolveOmxRoleName,
} from '../../src/index.js';
import { modelCatalogSchema } from '../../src/routing/catalog.js';

const testCatalog = modelCatalogSchema.parse({
  source: 'roles-test',
  entries: [
    {
      id: 'gpt-test-sol',
      reasoning: { supported: ['high'], default: 'high' },
    },
    {
      id: 'gpt-no-reasoning',
      reasoning: null,
    },
  ],
});

const expectRoleError = (operation: () => unknown, code: string): void => {
  try {
    operation();
  } catch (error) {
    expect(error).toBeInstanceOf(RoleCatalogError);
    expect((error as RoleCatalogError).code).toBe(code);
    return;
  }
  throw new Error(`expected RoleCatalogError ${code}`);
};

describe('role catalog parity', () => {
  it('maps all 30 OMX roles and generates every active or internal droid', () => {
    expect(OMX_ROLE_RECORDS).toHaveLength(30);
    expect(ROLE_CATALOG).toHaveLength(18);
    expect(() => {
      assertRoleCatalogParity();
    }).not.toThrow();

    for (const record of OMX_ROLE_RECORDS) {
      const target = findDroidRole(record.target);
      expect(target.droidName).toBe(record.target);
      expect(resolveOmxRoleName(record.name)).toBe(record.target);
      if (record.status === 'active' || record.status === 'internal') {
        expect(target.omxRole).toBe(record.name);
        expect(target.status === 'internal').toBe(record.status === 'internal');
      }
    }
    expect(resolveOmxRoleName('product-manager')).toBe('omd-analyst');
    expect(resolveOmxRoleName('style-reviewer')).toBe('omd-code-reviewer');
    expect(resolveOmxRoleName('build-fixer')).toBe('omd-debugger');
  });

  it('keeps every read-only role unable to receive a write tool', () => {
    for (const entry of ROLE_CATALOG) {
      const readOnly = entry.policy === 'read-only';
      expect(READ_ONLY_ROLES.includes(entry.role)).toBe(readOnly);
      if (readOnly) {
        expect(entry.allowedTools.filter((tool) => WRITE_TOOLS.includes(tool))).toEqual([]);
        expect(renderDroidMarkdown(entry)).toContain('This is a read-only role');
      } else {
        expect(entry.allowedTools).toContain('Edit');
      }
    }
  });

  it('rejects a catalog that grants a write tool to a read-only droid', () => {
    const planner = findDroidRole('planner');
    expect(
      droidCatalogSchema.safeParse([{ ...planner, allowedTools: ['Read', 'Edit'] }]).success,
    ).toBe(false);
    expect(
      droidCatalogSchema.safeParse([planner, { ...findDroidRole('executor'), role: 'planner' }])
        .success,
    ).toBe(false);
  });

  it('fails closed for unknown names and an incomplete parity inventory', () => {
    expectRoleError(() => findDroidRole('omd-missing'), 'unknown-role');
    expectRoleError(() => resolveOmxRoleName('missing'), 'unknown-role');
    expectRoleError(() => {
      assertRoleCatalogParity(
        ROLE_CATALOG,
        OMX_ROLE_RECORDS.filter((r) => r.name !== 'vision'),
      );
    }, 'catalog-invalid');
    expectRoleError(() => {
      assertRoleCatalogParity(
        ROLE_CATALOG,
        OMX_ROLE_RECORDS.map((r) => (r.name === 'vision' ? { ...r, target: 'omd-missing' } : r)),
      );
    }, 'catalog-invalid');
  });
});

describe('droid markdown generation', () => {
  it('defaults to model inherit and round-trips through the constrained parser', () => {
    const executor = findDroidRole('executor');
    const markdown = renderDroidMarkdown(executor);
    const parsed = parseDroidMarkdown(markdown);

    expect(parsed.frontmatter).toEqual({
      name: 'omd-executor',
      description: executor.description,
      model: 'inherit',
      tools: [...executor.allowedTools],
    });
    expect(parsed.body).toContain('Oh My Droid');
    expect(parsed.body).toContain('Modify only task-scoped files');
    expect(parsed.body).toContain('BLOCKED');
    expect(markdown.endsWith('\n')).toBe(true);
  });

  it('renders only validated explicit models and supported efforts', () => {
    const markdown = renderDroidMarkdown(findDroidRole('executor'), {
      model: 'gpt-test-sol',
      effort: 'high',
      catalog: testCatalog,
    });
    const parsed = parseDroidMarkdown(markdown);

    expect(parsed.frontmatter.model).toBe('gpt-test-sol');
    expect(parsed.frontmatter.reasoningEffort).toBe('high');

    const executor = parseDroidMarkdown(
      renderDroidMarkdown(findDroidRole('executor'), {
        model: 'gpt-no-reasoning',
        catalog: testCatalog,
      }),
    );
    expect(executor.frontmatter.reasoningEffort).toBeUndefined();
  });

  it('rejects unvalidated models and mismatched efforts', () => {
    const executor = findDroidRole('executor');
    expectRoleError(
      () => renderDroidMarkdown(executor, { model: 'gpt-test-sol' }),
      'invalid-model',
    );
    expectRoleError(
      () => renderDroidMarkdown(executor, { model: 'missing-model', catalog: testCatalog }),
      'invalid-model',
    );
    expectRoleError(
      () =>
        renderDroidMarkdown(executor, {
          model: 'gpt-test-sol',
          effort: 'low',
          catalog: testCatalog,
        }),
      'invalid-effort',
    );
    expectRoleError(
      () => renderDroidMarkdown(executor, { effort: 'high', catalog: testCatalog }),
      'invalid-effort',
    );
    expectRoleError(
      () =>
        renderDroidMarkdown(findDroidRole('explore'), {
          model: 'gpt-test-sol',
          catalog: testCatalog,
        }),
      'invalid-effort',
    );
  });

  it('rejects malformed frontmatter instead of guessing', () => {
    expectRoleError(() => parseDroidMarkdown('no frontmatter'), 'catalog-invalid');
    expectRoleError(
      () =>
        parseDroidMarkdown(
          '---\nname: omd-executor\ndescription: "x"\nmodel: inherit\ntools: ["Read"]\nunknown: true\n---\n\nbody\n',
        ),
      'catalog-invalid',
    );
    expectRoleError(
      () =>
        parseDroidMarkdown(
          '---\nname: omd-executor\ndescription: "x"\nmodel: inherit\nreasoningEffort: "high"\ntools: ["Read"]\n---\n\nbody\n',
        ),
      'catalog-invalid',
    );
    expectRoleError(
      () =>
        parseDroidMarkdown(
          '---\nname: omd-executor\ndescription: "x"\nmodel: inherit\ntools: not-json\n---\n\nbody\n',
        ),
      'catalog-invalid',
    );
  });
});
