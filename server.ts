import { serve } from "xanix/server";
import express from "express";
import Router from "./src/server/Router";
import { toRequest, toResponse } from "xanout/http";

const app = express();
const port = 3000;

const router = new Router("/api", {
  secret: "your-secret-key-here",
});

router.get("/example", () => {
  return new Response("Example route");
});

router.post("/example", async () => {
  const ctx = router.context();
  const body = await ctx.body();
  console.log(body);

  return new Response("Example route");
});

app.use("/api", async (req, res, next) => {
  const response = await router.fetch(toRequest(req));
  if (response instanceof Response) {
    return toResponse(res, response);
  } else {
    next();
  }
});
app.use(serve);
app.use(async (req, res, next) => {
  res.status(404).send("Not Found");
});
app.listen(port, () => {
  console.log(`Server is running on http://localhost:${port}`);
});
