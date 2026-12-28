import { createServer } from "node:http";
import { marketApi } from "./market.ts";
createServer((req, res) =>
  marketApi(req, res, () => {
    res.writeHead(404);
    res.end();
  }),
).listen(Number(process.env.MARKET_PORT ?? 8790), "127.0.0.1");
