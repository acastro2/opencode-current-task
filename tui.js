// CURRENT TASK panel for the OpenCode TUI sidebar.
//
// Shows one sentence: the agent's current understanding of what the whole
// conversation wants to achieve. The source is the harness workstream
// objective (set with workstream_update), read-only from the harness ledger.
// The panel never writes the ledger.

import { appendFileSync, existsSync } from "node:fs"
import { execFile } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import { BoxRenderable, RGBA, TextAttributes, TextRenderable } from "@opentui/core"

const LOG = "/tmp/opencode-current-task.log"
const POLL_MS = 2000
const FLASH_MS = 1800
const FLASH_STEP_MS = 300
const ORANGE = "#fb923c"
const ORANGE_HOT = "#fed7aa"
const EMPTY = "No objective yet. The agent sets it with workstream_update."

// Square corners, light dashed edges.
const DASHED = {
  topLeft: "┌",
  topRight: "┐",
  bottomLeft: "└",
  bottomRight: "┘",
  horizontal: "╌",
  vertical: "╎",
  topT: "┬",
  bottomT: "┴",
  leftT: "├",
  rightT: "┤",
  cross: "┼",
}

// The same pick as the harness: the session's latest open workstream.
const SQL =
  "select objective from workstreams where owner_session_id = ? and coalesce(state, '') != 'done' " +
  "order by updated_at desc, id desc limit 1"

function debug(line) {
  try {
    appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // A log that cannot be written must never break the TUI.
  }
}

function ledgerPath() {
  const state = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")
  return join(state, "harness", "ledger.db")
}

// Reader: bun:sqlite when the TUI runs on Bun, else the sqlite3 CLI.
// Resolves to the objective, null when none, or undefined on a read error.
async function makeReader(path) {
  try {
    const { Database } = await import("bun:sqlite")
    let db
    return async (session) => {
      if (!db) db = new Database(path, { readonly: true })
      const row = db.query(SQL).get(session)
      return row?.objective ?? null
    }
  } catch (error) {
    debug(`bun:sqlite unavailable, using sqlite3 CLI: ${error?.message ?? error}`)
  }
  return (session) =>
    new Promise((resolve) => {
      const sql = SQL.replace("?", `'${String(session).replace(/'/g, "''")}'`)
      execFile("sqlite3", ["-readonly", "-noheader", path, sql], { timeout: 1500 }, (error, out) => {
        if (error) {
          debug(`sqlite3 failed: ${error.message}`)
          return resolve(undefined)
        }
        resolve(out.trim() || null)
      })
    })
}

export default {
  id: "opencode.current-task",
  setup(context) {
    const renderer = context.renderer
    const path = ledgerPath()
    let read
    let sessionID
    let timer
    let flashTimer
    let stopped = false
    let shown // last text on screen; undefined until the first read
    let box, body

    const live = () => box && !box.isDestroyed

    // The host destroys the slot's nodes when the sidebar unmounts, so every
    // mount builds a fresh tree.
    function mount() {
      box = new BoxRenderable(renderer, {
        flexDirection: "column",
        flexShrink: 0,
        width: "100%",
        marginTop: 1,
        border: true,
        customBorderChars: DASHED,
        borderColor: ORANGE,
        title: " CURRENT TASK ",
        titleColor: ORANGE,
        titleAlignment: "left",
        paddingLeft: 1,
        paddingRight: 1,
        visible: false,
      })
      body = new TextRenderable(renderer, {
        content: "",
        width: "100%",
        flexShrink: 0,
        wrapMode: "word",
        fg: context.theme.text.base,
      })
      box.add(body)
      shown = undefined
    }
    mount()

    function paint(text) {
      if (!live()) return
      const empty = !text
      body.content = empty ? EMPTY : text
      body.fg = empty ? context.theme.text.muted : context.theme.text.base
      body.attributes = empty ? TextAttributes.ITALIC : 0
      if (!box.visible) box.visible = true
    }

    // A new sentence blinks the border a few times, then settles on orange.
    function flash() {
      if (flashTimer) clearTimeout(flashTimer)
      const start = Date.now()
      const stepFlash = () => {
        flashTimer = undefined
        if (!live()) return
        const age = Date.now() - start
        const done = age >= FLASH_MS
        const color = RGBA.fromHex(!done && Math.floor(age / FLASH_STEP_MS) % 2 === 0 ? ORANGE_HOT : ORANGE)
        box.borderColor = color
        box.titleColor = color
        if (!done) {
          flashTimer = setTimeout(stepFlash, FLASH_STEP_MS)
          flashTimer.unref?.()
        }
      }
      stepFlash()
    }

    // This session's objective, else the root conversation's.
    async function objectiveFor(id) {
      if (!read || !id) return undefined
      const own = await read(id)
      if (own) return own
      const root = context.data.session.root?.(id)
      if (root && root !== id) return read(root)
      return own
    }

    async function refresh() {
      if (!live()) return
      if (!existsSync(path)) {
        if (box.visible) box.visible = false
        return
      }
      if (!read) read = await makeReader(path)
      let text
      try {
        text = await objectiveFor(sessionID)
      } catch (error) {
        debug(`read failed: ${error?.message ?? error}`)
        return
      }
      if (text === undefined) return // read error: keep what is on screen
      const normalized = text ? text.replace(/\s+/g, " ").trim() : ""
      if (normalized === shown) return
      const changed = shown !== undefined && normalized !== ""
      shown = normalized
      paint(normalized)
      if (changed) flash()
    }

    // The slot API can only append to sidebar.content, which puts the panel
    // after Todo. We want it between MCP and Todo, so move our own node to
    // just after the sibling block whose first line is the MCP header.
    // shortcut: depends on host layout (not plugin API); if OpenCode adds a
    // slot order option, use that and delete this.
    function firstLine(node, depth = 0) {
      if (typeof node?.plainText === "string" && node.plainText.trim()) return node.plainText
      if (depth > 4 || typeof node?.getChildren !== "function") return ""
      for (const child of node.getChildren()) {
        const text = firstLine(child, depth + 1)
        if (text) return text
      }
      return ""
    }

    function placeAfterMcp() {
      let node = box
      for (let level = 0; level < 3 && node?.parent; level++, node = node.parent) {
        const parent = node.parent
        const siblings = parent.getChildren?.() ?? []
        const mcp = siblings.findIndex((s) => s !== node && /^\W*MCP\b/.test(firstLine(s)))
        if (mcp < 0) continue
        if (siblings.indexOf(node) === mcp + 1) return
        parent.remove(node)
        const anchor = parent.getChildren()[mcp + 1]
        if (anchor) parent.insertBefore(node, anchor)
        else parent.add(node)
        return
      }
    }

    function schedule() {
      if (stopped) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(async () => {
        timer = undefined
        try {
          if (live()) placeAfterMcp()
        } catch (error) {
          debug(`place failed: ${error?.message ?? error}`)
        }
        await refresh().catch((error) => debug(`refresh failed: ${error?.stack ?? error}`))
        schedule()
      }, POLL_MS)
      timer.unref?.()
    }

    const unregisterSlot = context.ui.slot({
      append: "sidebar.content",
      render: (input) => {
        const next = input?.sessionID
        const remount = !live()
        if (remount) mount()
        if (remount || next !== sessionID) {
          sessionID = next
          shown = undefined
          refresh().catch((error) => debug(`refresh failed: ${error?.stack ?? error}`))
        }
        // The host attaches the node after render returns; place it then.
        setTimeout(() => {
          try {
            if (live()) placeAfterMcp()
          } catch (error) {
            debug(`place failed: ${error?.message ?? error}`)
          }
        }, 50).unref?.()
        return box
      },
    })

    schedule()
    debug("setup")

    return () => {
      stopped = true
      if (timer) clearTimeout(timer)
      if (flashTimer) clearTimeout(flashTimer)
      unregisterSlot?.()
      if (live()) box.destroy?.()
      debug("cleanup")
    }
  },
}
