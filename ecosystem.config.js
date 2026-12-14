module.exports = {
  apps: [{
    name: "aplicares-sync",
    script: "./src/app.js",
    watch: false,
    max_memory_restart: "300M",
    env: {
      NODE_ENV: "production",
    }
  }]
}