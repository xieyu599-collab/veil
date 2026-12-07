"""Exercise installed memory servers through MCP using synthetic portable records.

Run with a Python environment containing the MCP client SDK. Third-party packages
belong in isolated environments, not Veil's runtime dependencies.
"""
import argparse
import asyncio
import importlib.metadata
import json
import os
from pathlib import Path
import site
import time

# Also supports isolated package directories when Windows venv launchers are unavailable.
if os.environ.get("VEIL_COMPARISON_CLIENT_SITE"):
    site.addsitedir(os.environ["VEIL_COMPARISON_CLIENT_SITE"])

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


def result_data(result):
    if getattr(result, "is_error", getattr(result, "isError", False)):
        raise RuntimeError(str(result))
    structured = getattr(result, "structured_content", getattr(result, "structuredContent", None))
    if structured is not None:
        data = structured
    else:
        texts = [item.text for item in result.content if hasattr(item, "text")]
        text = "\n".join(texts)
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            data = {"text": text}
    if isinstance(data, dict) and (data.get("success") is False or data.get("error")
                                  or data.get("status") in ("error", "refused", "failed")):
        raise RuntimeError(json.dumps(data, ensure_ascii=False))
    if isinstance(data, dict) and isinstance(data.get("text"), str) and data["text"].lstrip().lower().startswith(("error", "failed", "❌")):
        raise RuntimeError(data["text"])
    return data


def message_ids(data, records, aliases=None):
    strings = []

    def visit(value):
        if isinstance(value, str):
            strings.append(value)
        elif isinstance(value, dict):
            for child in value.values():
                visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)

    visit(data)
    found = []
    for value in strings:
        for alias, message_id in (aliases or {}).items():
            if alias in value and message_id not in found:
                found.append(message_id)
        for record in records:
            message_id = record["source"]["messageId"]
            if (value == message_id or record["id"] in value) and message_id not in found:
                found.append(message_id)
    return found


async def run(args):
    if args.out.suffix != ".json" or args.out.exists():
        raise ValueError("Choose a new .json output file")
    records = [json.loads(line) for line in (args.fixture / "records.jsonl").read_text(encoding="utf8").splitlines() if line.strip()]
    fixture = json.loads((args.fixture / "cases.json").read_text(encoding="utf8"))
    import re
    if any(not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", record["source"]["conversationId"])
           or not re.fullmatch(r"message-[a-f0-9]{64}", record["id"]) for record in records):
        raise ValueError("Unsupported synthetic fixture identifiers")
    data_root = args.out.with_suffix("")
    data_root.mkdir()  # Require a fresh isolated store for each measurement.
    env = dict(os.environ)
    env.update({
        "BASIC_MEMORY_CONFIG_DIR": str(data_root / "basic-config"),
        "BASIC_MEMORY_HOME": str(data_root / "notes"),
        "BASIC_MEMORY_FORCE_LOCAL": "true",
        "BASIC_MEMORY_NO_PROMOS": "true",
        "MCP_MEMORY_BASE_DIR": str(data_root / "service"),
        "MCP_MEMORY_STORAGE_BACKEND": "sqlite_vec",
        "MCP_MDNS_ENABLED": "false",
        "MCP_CONSOLIDATION_ENABLED": "false",
        "MCP_INIT_TIMEOUT": "3",
        "MCP_MEMORY_USE_ONNX": "false",
        "HF_HOME": str(data_root / "models"),
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "PYTHONUTF8": "1",
    })
    prefix = ""
    if args.server_site:
        env["PYTHONPATH"] = str(args.server_site)
        prefix = "import os,site;site.addsitedir(os.environ['PYTHONPATH']);"
    entry = "from basic_memory.cli.main import app;app()" if args.engine == "basic" else "from mcp_memory_service.cli.main import main;main()"
    command_args = ["-S", "-c", prefix + entry, "mcp" if args.engine == "basic" else "server"] if args.server_site else [
        "-c", entry, "mcp" if args.engine == "basic" else "server"
    ]
    calls = []
    aliases = {}
    output = {"engine": args.engine, "mode": "MCP text search" if args.engine == "basic" else "MCP exact substring search; semantic search disabled",
              "semanticEvaluated": False, "cases": [], "calls": calls}
    package_name = "basic-memory" if args.engine == "basic" else "mcp-memory-service"
    if args.server_site:
        output["packageVersion"] = next((distribution.version
            for distribution in importlib.metadata.distributions(path=[str(args.server_site)])
            if distribution.metadata["Name"].lower().replace("_", "-") == package_name), "unknown")

    def source_metadata(record):
        return {"source_message_id": record["source"]["messageId"], "archive_id": record["id"],
                "source_role": record["role"], "source": record["source"], "occurred_at": record["occurredAt"]}
    with (data_root / "server.log").open("w", encoding="utf8") as log:
        async with stdio_client(StdioServerParameters(command=str(args.python), args=command_args, env=env), errlog=log) as (read, write):
            async with ClientSession(read, write) as session:
                initialized = await asyncio.wait_for(session.initialize(), 60)
                output["serverInfo"] = initialized.model_dump(mode="json", by_alias=True)
                tools = await asyncio.wait_for(session.list_tools(), 30)
                output["tools"] = [tool.name for tool in tools.tools]

                async def call(name, arguments):
                    started = time.perf_counter()
                    result = result_data(await asyncio.wait_for(session.call_tool(name, arguments), 90))
                    calls.append({"tool": name, "arguments": arguments, "result": result,
                                  "elapsedMs": round((time.perf_counter() - started) * 1000, 2)})
                    return result

                if args.engine == "basic":
                    for group in sorted({record["source"]["conversationId"] for record in records}):
                        await call("bm_project", {"command": "create", "name": group, "path": str(data_root / group), "output_format": "json"})
                stored = {}
                for record in records:
                    source = record["source"]
                    metadata = source_metadata(record)
                    if args.engine == "basic":
                        stored[source["messageId"]] = await call("bm_write", {
                            "project": source["conversationId"], "identifier": record["id"] + ".md",
                            "title": source["messageId"], "content": record["content"], "metadata": metadata, "output_format": "json",
                        })
                    else:
                        stored[source["messageId"]] = await call("memory_store", {
                            "content": record["content"], "conversation_id": source["conversationId"],
                            "metadata": {**metadata, "type": "observation"}, "store": source["conversationId"],
                        })
                        for digest in re.findall(r"\b[a-f0-9]{64}\b", json.dumps(stored[source["messageId"]])):
                            aliases[digest] = source["messageId"]

                async def search(query):
                    if args.engine == "basic":
                        return await call("bm_search", {"project": "arm", "query": query, "mode": "text", "page_size": 3, "output_format": "json"})
                    return await call("memory_search", {"query": query, "mode": "exact", "store": "arm", "limit": 3})

                for case in fixture["queries"]:
                    result = await search(case["query"])
                    ids = message_ids(result, records, aliases)
                    output["cases"].append({"id": case["id"], "ids": ids,
                        "passed": bool(set(case["expectedMessageIds"]) & set(ids)) if case["expectedMessageIds"] else not ids})

                updated = next(record for record in records if record["source"]["messageId"] == fixture["update"]["messageId"])
                deleted = next(record for record in records if record["source"]["messageId"] == fixture["delete"]["messageId"])
                if args.engine == "basic":
                    await call("bm_write", {"project": "arm", "identifier": updated["id"] + ".md",
                        "title": updated["source"]["messageId"], "content": fixture["update"]["content"],
                        "metadata": source_metadata(updated), "overwrite": True, "output_format": "json"})
                    await call("bm_delete", {"project": "arm", "identifier": deleted["id"] + ".md", "output_format": "json"})
                else:
                    def source_hash(message_id):
                        data = stored[message_id]
                        if isinstance(data, dict):
                            for key in ("content_hash", "hash"):
                                if data.get(key):
                                    return data[key]
                        match = re.search(r"\b[a-f0-9]{64}\b", json.dumps(data))
                        if not match:
                            raise RuntimeError("Store result did not expose a source hash")
                        return match.group()

                    changed = await call("memory_update", {"content_hash": source_hash(updated["source"]["messageId"]),
                        "updates": {"content": fixture["update"]["content"], "reason": "synthetic source correction"}, "versioned": True})
                    for digest in re.findall(r"\b[a-f0-9]{64}\b", json.dumps(changed)):
                        aliases[digest] = updated["source"]["messageId"]
                    await call("memory_delete", {"content_hash": source_hash(deleted["source"]["messageId"]), "store": "arm"})
                output["updatedSourceSearchable"] = updated["source"]["messageId"] in message_ids(await search(fixture["update"]["query"]), records, aliases)
                output["deletedSourceExcluded"] = deleted["source"]["messageId"] not in message_ids(await search(fixture["delete"]["query"]), records, aliases)
    args.out.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps({key: value for key, value in output.items() if key not in ("calls", "serverInfo", "tools")}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=["basic", "service"], required=True)
    parser.add_argument("--fixture", type=Path, required=True)
    parser.add_argument("--python", type=Path, required=True)
    parser.add_argument("--server-site", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    arguments = parser.parse_args()
    asyncio.run(run(arguments))
