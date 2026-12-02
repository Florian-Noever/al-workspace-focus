import * as z from 'zod';

import { FocusError } from '../shared/focusTypes';
import { readJsoncObject } from '../shared/jsonc';

const Literal = z.string().refine(value => !value.includes('\0') && !value.includes('${'));
const NonemptyLiteral = Literal.refine(value => value.trim().length > 0);
const ServerName = z.string().regex(/^[a-z0-9][a-z0-9_.-]*$/i).refine(value => value !== 'constructor' && value !== 'prototype');
const EnvironmentName = z.string().regex(/^[a-z_][a-z0-9_]*$/i);
const HeaderName = z.string().regex(/^[!#$%&'*+.^_`|~0-9a-z-]+$/i);
const HttpUrl = NonemptyLiteral.refine(value => {
    if (!/^https?:\/\//i.test(value) || /\s/.test(value)) {
        return false;
    }
    try {
        const url = new URL(value);
        return !url.username && !url.password && !url.hash;
    } catch {
        return false;
    }
});

const ServerSchema = z.union([
    z.strictObject({
        type: z.literal('stdio').default('stdio'),
        command: NonemptyLiteral,
        args: z.array(Literal).optional(),
        env: z.record(EnvironmentName, z.union([Literal, z.number()])).optional(),
        cwd: NonemptyLiteral.optional()
    }),
    z.strictObject({
        type: z.literal('http').default('http'),
        url: HttpUrl,
        headers: z.record(HeaderName, Literal.refine(value => !value.includes('\r') && !value.includes('\n'))).optional()
    })
]);

const McpConfigSchema = z.strictObject({
    $schema: z.string().optional(),
    inputs: z.array(z.unknown()).optional(),
    servers: z.record(z.string(), z.unknown()).default({})
});

export type McpServer = z.output<typeof ServerSchema> & { readonly name: string };

export function readMcpConfig(text: string): { readonly servers: readonly McpServer[]; readonly skipped: number } {
    const config = McpConfigSchema.safeParse(readJsoncObject(text, 'MCP configuration').value);
    if (!config.success) {
        throw new FocusError('invalid-mcp-config', 'Expected a servers object without unsupported file-wide options.');
    }
    const servers: McpServer[] = [];
    let skipped = 0;
    for (const [name, value] of Object.entries(config.data.servers)) {
        const parsed = ServerSchema.safeParse(value);
        if (ServerName.safeParse(name).success && parsed.success) {
            servers.push({ ...parsed.data, name });
        } else {
            skipped++;
        }
    }
    return { servers, skipped };
}
