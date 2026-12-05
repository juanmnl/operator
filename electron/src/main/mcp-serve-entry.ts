// The MCP server started as plain Node: `ELECTRON_RUN_AS_NODE=1 <Operator binary> mcp-serve.cjs`.
//
// Each lane has one of these for as long as it runs. Started through the app's main entry
// (`<binary> --mcp-serve`) it is a full Electron process and brings a GPU helper and a network
// helper with it: measured 2026-12-04 on 0.29.0, 13 lanes, about 40 MB for the process plus about
// 38 MB for the two helpers, each. As Node it has no helpers.
//
// Nothing this file reaches may import `electron`: in this mode the module is not available.
// `scripts/build-main.mjs` fails the build if the bundle contains such a require.
import { serve } from './mcp-serve'

serve()
