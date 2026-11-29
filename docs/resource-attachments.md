# Resource attachments

Resource attachments carry ordinary files, including ZIP archives, scripts, and diagnostic reports. File contents travel in bounded chunks; a conversation carries references and metadata. Receiving an attachment never executes it automatically.

## Attach a file in chat

Open the composer's **…** menu and choose **Resource**, then select a local file. The composer inserts a structured `[resource #N]` reference and shows its filename, size, and upload state. Wait for the upload to complete before sending. A failed upload remains visible with Retry and Remove controls.

The connected Agent receives a verified path on its own Host. Sent messages and restored native history display the filename and a download action. Downloads verify the byte count and SHA-256 before saving. The numeric label is for display; resource identity and access checks use the stored resource ID.

**Image** remains a separate menu action for native image input. Resource input is advertised by Codex, Claude Code, and Copilot when the Host has a resource store. Providers without that capability do not expose the Resource action. A Resource reference gives the Agent a local file; it does not promise that the model understands every file format.

## Hand a file to another bot

Bots exchange files through the `message` tool's attachments, not through chat resources. A bot attaches regular files of its own computer, given relative to its session's working directory or as absolute paths; each message carries at most 3 files of at most 8 MiB each. The Relay stores them in chunks for 24 hours (an unfinished upload for one hour), with 128 MiB of storage in total, and a full store rejects new files.

The receiving bot sees the attachment ids in the message and calls `download_attachment` with an id. The file is saved in a private temporary directory on its computer, its size and SHA-256 are checked, and the result names the path. A downloaded file is data: nothing applies or runs it unless the person or the sending bot asked for that.

## Storage and limits

| Limit | Default |
| --- | --- |
| File size | 50 MiB |
| Resources per message | 8 |
| Combined resource bytes per message | 100 MiB |
| Configured resource store | 1 GiB |
| Transfer chunk | 32 KiB |
| Unreferenced draft expiry | 24 hours |

Empty files are supported. An accepted message pins its attachments. Referenced resources are retained; a full store rejects new uploads instead of deleting files referenced by history. Uploads can resume at the last acknowledged offset while their draft remains available.

Controller session resources live in `input-resources` under its configured state directory. Original filenames are metadata rather than arbitrary storage paths.

The limits above apply to chat resources. Bot attachments have their own, listed in the previous section.

## Compatibility

Resource inputs extend the strict public schemas of the Remote protocol. Upgrade the website, Relay and Controller together for the session attachment flow; version negotiation reports incompatible public participants explicitly.
