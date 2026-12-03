/** Anthropic replies in the exact shape the Messages API returns them, for
 *  the tests of keeping a reply's content and sending it back. Kept out of
 *  the build in tsconfig.json, like liveTestHelpers.ts. */

/** The reply that broke a Perry chat: thinking, a hosted web search,
 *  thinking again, then a client tool call. */
export function webSearchReplyContent(): any[] {
  return [
    { type: "thinking", thinking: "Searching for programs.", signature: "sig-1" },
    {
      type: "server_tool_use",
      id: "srvtoolu_1",
      name: "web_search",
      input: { query: "UMN robotics masters" },
    },
    {
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_1",
      content: [
        {
          type: "web_search_result",
          url: "https://cse.umn.edu/robotics",
          title: "Robotics",
          encrypted_content: "enc-1",
          page_age: null,
        },
      ],
    },
    { type: "thinking", thinking: "", signature: "sig-2" },
    {
      type: "tool_use",
      id: "toolu_1",
      name: "fetchMarkdown",
      input: { baseUrl: "https://cse.umn.edu/robotics" },
    },
  ];
}

/** The same reply with a cited text block and a redacted thinking block
 *  before the tool call. */
export function webSearchReplyWithTextContent(): any[] {
  const content = webSearchReplyContent();
  const toolUse = content.pop();
  content.push(
    {
      type: "text",
      text: "The program page is at cse.umn.edu.",
      citations: [
        {
          type: "web_search_result_location",
          url: "https://cse.umn.edu/robotics",
          title: "Robotics",
          encrypted_index: "idx-1",
          cited_text: "Robotics M.S.",
        },
      ],
    },
    { type: "redacted_thinking", data: "redacted-1" },
    toolUse,
  );
  return content;
}

/** A full Messages API response around `content`. */
export function anthropicResponse(content: any[]): any {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1, server_tool_use: { web_search_requests: 1 } },
  };
}
