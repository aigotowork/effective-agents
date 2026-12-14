import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROMPTS_DIR = path.resolve(__dirname, "..", "..", "prompts");

/**
 * Loads versioned Markdown prompt templates from `prompts/<lang>/<name>.md`
 * with in-memory caching and placeholder rendering.
 */
export class PromptRegistry {
  /**
   * @param {Object} [options]
   * @param {string} [options.promptsDir]
   */
  constructor({ promptsDir = DEFAULT_PROMPTS_DIR } = {}) {
    this.promptsDir = promptsDir;
    /** @type {Map<string, string>} */
    this.cache = new Map();
  }

  /**
   * Load raw template text for `<lang>/<name>.md`.
   * Falls back to `zh-CN` if the requested language file is absent.
   * @param {string} language
   * @param {string} name
   * @returns {string}
   */
  getTemplate(language, name) {
    const key = `${language}/${name}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const primaryPath = path.join(this.promptsDir, language, `${name}.md`);
    const fallbackPath = path.join(this.promptsDir, "zh-CN", `${name}.md`);
    const targetPath = fs.existsSync(primaryPath) ? primaryPath : fallbackPath;

    const content = fs.readFileSync(targetPath, "utf8").trim();
    this.cache.set(key, content);
    return content;
  }

  /**
   * Render a template by substituting `{{key}}` placeholders.
   * @param {string} language
   * @param {string} name
   * @param {Record<string, string | number>} [vars]
   * @returns {string}
   */
  render(language, name, vars = {}) {
    const template = this.getTemplate(language, name);
    return template.replace(/\{\{(\w+)\}\}/g, (_, k) =>
      Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : "",
    );
  }
}
