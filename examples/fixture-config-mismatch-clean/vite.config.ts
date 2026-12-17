import { fileURLToPath } from 'node:url'

export default {
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
    },
  },
}
