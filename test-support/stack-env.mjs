/** Reads the connection details the throwaway stack script exports to tests. */

function need(env, key) {
  const value = env[key];
  if (!value) {
    throw new Error(`${key} is not set. Run via \`pnpm test:stack\` / \`pnpm verify\` so a throwaway stack provides it.`);
  }
  return value;
}

export function testStack(env = process.env) {
  return {
    project: need(env, "AIDVERSARY_TEST_PROJECT"),
    redisUrl: need(env, "AIDVERSARY_TEST_REDIS_URL"),
    minioUrl: need(env, "AIDVERSARY_TEST_MINIO_URL"),
    minioUser: need(env, "AIDVERSARY_TEST_MINIO_USER"),
    minioPassword: need(env, "AIDVERSARY_TEST_MINIO_PASSWORD"),
    targetHost: need(env, "AIDVERSARY_TEST_TARGET_HOST"),
    targetPort: Number(need(env, "AIDVERSARY_TEST_TARGET_PORT")),
    decoyHost: need(env, "AIDVERSARY_TEST_DECOY_HOST"),
    workerImage: need(env, "AIDVERSARY_TEST_WORKER_IMAGE"),
  };
}
