/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  ChatMessage,
  requestAIDebug as serviceRequestAIDebug,
  requestAIExplain as serviceRequestAIExplain,
  requestAIChat as serviceRequestAIChat,
} from '../services/geminiService';

export type { ChatMessage };

export async function sendAidebugRequest(
  code: string,
  errorOutput: string,
  context?: string
) {
  return await serviceRequestAIDebug(code, errorOutput, context);
}

export const requestAIDebug = sendAidebugRequest;

export async function requestAIExplain(code: string, question?: string): Promise<string> {
  return await serviceRequestAIExplain(code, question);
}

export async function requestAIChat(
  messages: { role: 'user' | 'assistant'; content: string }[],
  currentCode?: string
): Promise<string> {
  return await serviceRequestAIChat(messages, currentCode);
}

export default {
  sendAidebugRequest,
  requestAIDebug,
  requestAIExplain,
  requestAIChat,
};
