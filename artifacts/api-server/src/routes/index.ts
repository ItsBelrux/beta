import { Router, type IRouter } from "express";
import healthRouter from "./health";
import obfuscateRouter from "./obfuscate";

const router: IRouter = Router();

router.use(healthRouter);
router.use(obfuscateRouter);

export default router;
