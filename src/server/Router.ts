import { Router } from "xanout";

const router = Router();

router.get("/asd", () => {
  return new Response("Hello, world!");
});

export default router;
