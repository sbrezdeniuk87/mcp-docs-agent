import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { MCPClient } from "./client.js";

const anthropic = new Anthropic();
const rl = readline.createInterface({ input, output });

const MODEL = {
  model: "claude-haiku-5-5",
  max_tokens: 1000
} 

async function runAgent(messages: Anthropic.MessageParam[], tools: Anthropic.Tool[], mcp: MCPClient): Promise<string> {
  let response = await anthropic.messages.create({
    ...MODEL,
    tools: tools,
    messages
  });

  
  while (response.stop_reason === "tool_use") {
    messages.push({
      role: "assistant",
      content: response.content
    });

    const toolResults: Anthropic.ToolResultBlockParam[] = [];

    for (const block of response.content) {
      if (block.type === "tool_use") {
        console.log('block.name', block.name);
        console.log('block.input', block.input);
        // 1. виклич mcp.callTool(...) з block.name і block.input
        const result = await mcp.callTool(block.name, block.input as Record<string, unknown>);
        // 2. дістань текст із result.content (масив { type: "text", text })
        // console.log('result.content', result.content);
        const text = result.content
          .filter(item => item.type === 'text')
          .map(item => item.text)
          .join("\n");
        // 3. toolResults.push({ type: ..., tool_use_id: ..., content: ... })
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: text
        });
      }
    }

    messages.push({ 
        role: "user",
        content: toolResults
      });

    response = await anthropic.messages.create({
      ...MODEL,
      tools: tools,
      messages
    });    
  }

  messages.push({ 
      role: "assistant",
      content: response.content
    });
  
  const finalText = response.content
    .filter(item => item.type === 'text')
    .map(item => item.text)
    .join("\n");

  return finalText;
};

async function main() {
  const mcp = new MCPClient("node", ["dist/index.js"]);
  await mcp.connect();
  const messages: Anthropic.MessageParam[] = [];

  try {
    // TODO 1: отримати список тулзів із MCP
    const toolsList = await mcp.listTools();
    // TODO 2: перетворити їх на Anthropic.Tool[]
    const anthropicTools: Anthropic.Tool[] = toolsList.map(
      tool => (
        { name: tool.name,
          description: tool.description,
          input_schema: tool.inputSchema
        }
      )
    );

    while(true) {
      const answer = (await rl.question("You: ")).trim();

      if (!answer) continue;

      if(answer === 'exit') break;

      const messagesLength = messages.length
      messages.push({ 
        role: "user",
        content: answer
      });

      try{
        const reply = await runAgent(messages, anthropicTools, mcp);
        console.log('reply', reply);
      }catch(error) {
        messages.splice(messagesLength)
        console.error('error', error);
      }
      
    }

    
  } finally {
    await mcp.close();
    rl.close();
  }
}



main().catch(console.error);