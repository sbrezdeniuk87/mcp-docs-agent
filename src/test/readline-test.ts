import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const rl = readline.createInterface({ input, output });

let answer = "";
while (answer !== "exit") {
  answer = await rl.question("You: ");
  console.log("Ти написав:", answer);
}

rl.close();
