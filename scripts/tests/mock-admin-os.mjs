// Administrative reconciliation tests use a fixture identity, independent of
// the host account and Windows sandbox permissions. Child test process only.
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
os.userInfo = () => ({ username: "mock-admin" });
syncBuiltinESMExports();
