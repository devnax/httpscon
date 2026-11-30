import express from "express";
import router from "./src/server/Router";
import { toRequest, toResponse } from "xanout/http";
const app = express();
const port = 3000;

app.get("/", (req, res) => {
  res.send("Hello, world!");
});

app.use(async (req, res, next) => {
  const response = await router.fetch(toRequest(req));
  if (response instanceof Response) {
    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    res.status(response.status);
    response.text().then((body) => res.send(body));
  } else {
    next();
  }
});

app.listen(port, () => {
  console.log(`Server is running at http://localhost:${port}`);
});
