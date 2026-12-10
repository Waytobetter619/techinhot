import {readFile} from "node:fs/promises";
import {closeDb} from "../packages/backend/src/db.ts";
import {validateWindows} from "../modules/paper-github/validation.ts";

try {
  const path=process.argv[2];
  if (!path) throw new Error("请提供标注窗口 JSON 文件路径");
  console.log(JSON.stringify(await validateWindows(JSON.parse(await readFile(path,"utf8"))),null,2));
} finally {
  await closeDb();
}
