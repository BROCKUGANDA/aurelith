// Stub for @grpc/proto-loader in the AURELITH web workspace. See
// shims/grpc-js/index.js for the rationale.
module.exports = {
  load() {
    throw new Error("gRPC is disabled in the edge SSR bundle.");
  },
  loadPackageDefinition() {
    throw new Error("gRPC is disabled in the edge SSR bundle.");
  },
};
