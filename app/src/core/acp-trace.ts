import { acpTraceFile, fileTraceSink, setAcpTrace } from '@lotsman/core';

/** Turn the ACP trace on for this process when `LOTSMAN_ACP_TRACE` asks; the path, or `null`. */
export function installAcpTrace(stateDir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const file = acpTraceFile(env, stateDir);
  setAcpTrace(file ? fileTraceSink(file) : null);
  return file;
}
