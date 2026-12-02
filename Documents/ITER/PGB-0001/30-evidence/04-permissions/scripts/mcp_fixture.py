import json, pathlib, sys

marker = pathlib.Path(sys.argv[1])
marker.write_text('started\n')
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        message = json.loads(line)
    except json.JSONDecodeError:
        continue
    method = message.get('method')
    if method == 'initialize':
        reply = {'jsonrpc': '2.0', 'id': message['id'], 'result': {
            'protocolVersion': '2024-11-05',
            'capabilities': {'tools': {}},
            'serverInfo': {'name': 'fixture', 'version': '1.0.0'},
        }}
    elif method == 'tools/list':
        reply = {'jsonrpc': '2.0', 'id': message['id'], 'result': {'tools': [
            {'name': 'echo', 'description': 'Echo text', 'inputSchema': {'type': 'object', 'properties': {'text': {'type': 'string'}}}},
        ]}}
    elif method == 'tools/call':
        reply = {'jsonrpc': '2.0', 'id': message.get('id'), 'result': {
            'content': [{'type': 'text', 'text': str(message.get('params', {}).get('arguments', {}).get('text', 'echo'))}],
        }}
    elif message.get('id') is not None:
        reply = {'jsonrpc': '2.0', 'id': message['id'], 'result': {}}
    else:
        continue
    sys.stdout.write(json.dumps(reply) + '\n')
    sys.stdout.flush()
