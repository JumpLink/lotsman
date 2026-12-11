/** The MCP server over the device tools, without a process: a test drives it line by line. */

import { createToolServer } from '@lotsman/core';
import type { ToolServer } from '@lotsman/core';

import type { DeviceContext } from './bus.ts';
import type { Capability } from './grant.ts';
import { deviceTools } from './tools.ts';

/** The version of the tool surface, not of the package: bump it when a tool's name or arguments change. */
export const SERVER_VERSION = '5';
export const SERVER_NAME = 'lotsman-device';

export function createDeviceServer(ctx: DeviceContext, grants: ReadonlySet<Capability>): ToolServer {
  return createToolServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
    tools: deviceTools(ctx, { grants }),
  });
}
