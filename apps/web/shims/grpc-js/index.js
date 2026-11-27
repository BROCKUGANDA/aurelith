// Stub for @grpc/grpc-js in the AURELITH web workspace.
//
// The Firebase Firestore Node build (`@firebase/firestore` index.node.mjs)
// side-effect imports @grpc/grpc-js, which compiles protobuf definitions with
// `new Function()` at module load. Cloudflare Workers forbid code generation
// from strings, so the real package crashes every SSR request. The web app
// only uses the browser Firestore build; gRPC is never invoked at runtime.
module.exports = {};
