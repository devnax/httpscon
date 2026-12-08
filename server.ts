import { serve } from "xanix/server";
import express from "express";
import fs from "node:fs";
import { DiskStorage, Router } from "./src/server";
import { toRequest, toResponse } from "xanout/http";
import path from "node:path";

const app = express();
const port = 3000;

const storage = new DiskStorage({
  dir: path.join(process.cwd(), "uploads"),
});

const router = new Router("/api", {
  // secret: "your-secret-key-here",
  // file: {
  //   upload: (chunk, index, meta) => {
  //     const uploadDir = path.join(process.cwd(), "uploads");
  //     if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir);
  //     const filePath = path.join(uploadDir, meta.id);
  //     fs.appendFileSync(filePath, Buffer.from(chunk));
  //   },
  //   delete: (id) => {
  //     const uploadDir = path.join(process.cwd(), "uploads");
  //     const filePath = path.join(uploadDir, id);
  //     if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  //   },
  // },
  file: storage.hooks,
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

// initial middleware for API routes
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
