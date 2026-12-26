export default [
  {
    ignores: ["node_modules/**", "data/**"]
  },
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "commonjs",
      globals: {
        Module: "readonly",
        Log: "readonly",
        document: "readonly",
        window: "readonly",
        Image: "readonly",
        Intl: "readonly",
        URL: "readonly",
        process: "readonly",
        Buffer: "readonly",
        console: "readonly",
        setInterval: "readonly",
        clearInterval: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        __dirname: "readonly",
        module: "readonly",
        require: "readonly"
      }
    },
    rules: {
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
      "no-undef": "error",
      "eqeqeq": ["error", "always"],
      "prefer-const": "error",
      "no-var": "error"
    }
  },
  {
    files: ["**/*.mjs"],
    languageOptions: {
      sourceType: "module"
    }
  }
];
