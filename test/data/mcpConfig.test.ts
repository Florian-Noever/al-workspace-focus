import { describe, expect, it } from 'vitest';

import { readMcpConfig } from '../../src/workspace/mcpConfig';

describe('inherited MCP configuration', () => {
    it('reads JSONC stdio and HTTP definitions without changing literal values', () => {
        expect(readMcpConfig(`\uFEFF{
            // Both explicit and VS Code's inferred types are supported.
            "servers": {
                "al-symbols-mcp": { "type": "stdio", "command": "npx", "args": ["al-mcp-server"], },
                "local-tool": { "command": "node", "cwd": "tools/test server", "args": [""], "env": { "MODE": "test", "PORT": 3000 } },
                "http-tool": { "url": "https://example.test/mcp", "headers": { "X-Test": "literal" } },
            },
        }`)).toEqual({
            servers: [
                { name: 'al-symbols-mcp', type: 'stdio', command: 'npx', args: ['al-mcp-server'] },
                { name: 'local-tool', type: 'stdio', command: 'node', cwd: 'tools/test server', args: [''], env: { MODE: 'test', PORT: 3000 } },
                { name: 'http-tool', type: 'http', url: 'https://example.test/mcp', headers: { 'X-Test': 'literal' } }
            ],
            skipped: 0
        });
    });

    it('keeps compatible siblings without dropping unsupported behavior from other entries', () => {
        const result = readMcpConfig(JSON.stringify({
            inputs: [{ id: 'key', type: 'promptString' }],
            servers: {
                good: { command: 'node', args: ['server.js'] },
                prompts: { command: 'node', args: ['${input:key}'] },
                commands: { url: 'https://example.test/mcp', headers: { Authorization: '${command:getToken}' } },
                path: { command: 'node', cwd: '${workspaceFolder}' },
                envFile: { command: 'node', envFile: '.env' },
                removeEnv: { command: 'node', env: { SECRET: null } },
                sandboxed: { command: 'node', sandboxEnabled: true },
                oauth: { url: 'https://example.test/mcp', oauth: { clientId: 'test' } },
                sse: { type: 'sse', url: 'https://example.test/mcp' },
                badUrl: { url: 'file:///server' },
                injectedHeader: { url: 'https://example.test/mcp', headers: { 'X-Test': 'first\r\nsecond' } },
                invalid: { command: ' ', args: [1] }
            }
        }));
        expect(result).toEqual({ servers: [{ name: 'good', type: 'stdio', command: 'node', args: ['server.js'] }], skipped: 11 });
    });

    it('does not import any servers under an unsupported shared policy or malformed document', () => {
        expect(() => readMcpConfig('{"sandbox":{"filesystem":{"denyRead":["private"]}},"servers":{"server":{"command":"node"}}}')).toThrow(/file-wide/);
        expect(() => readMcpConfig('{"servers": []}')).toThrow(/servers object/);
        expect(() => readMcpConfig('{"servers":')).toThrow(/MCP configuration/);
    });
});
