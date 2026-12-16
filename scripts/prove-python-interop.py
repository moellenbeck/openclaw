import asyncio
import json
import os
import sys
from uuid import uuid4

import httpx
from google.protobuf.json_format import ParseDict
from a2a.client import ClientConfig, ClientFactory
from a2a.types import a2a_pb2 as p
from a2a.utils.errors import InvalidParamsError, TaskNotFoundError, UnsupportedOperationError


async def expect_error(operation, expected):
    try:
        await operation
    except expected:
        return
    raise AssertionError(f'expected {expected.__name__}')


def text_of(artifact):
    return ''.join(part.text for part in artifact.parts)


async def main():
    phase = sys.argv[1]
    shared = json.loads(os.environ['INTEROP_CASE'])
    async with httpx.AsyncClient(timeout=90, headers={'Authorization': 'Bearer a2a-lab-synthetic-alpha'}) as http, httpx.AsyncClient(timeout=90, headers={'Authorization': 'Bearer a2a-lab-synthetic-beta'}) as foreign:
        card = ParseDict((await http.get('http://gateway:18789/.well-known/agent-card.json')).json(), p.AgentCard())
        assert card.capabilities.streaming
        client = ClientFactory(ClientConfig(httpx_client=http, streaming=True)).create(card)
        beta = ClientFactory(ClientConfig(httpx_client=foreign, streaming=True)).create(card)

        async def stats():
            return (await http.get('http://model:8080/stats')).json()

        async def listing(**params):
            return await client.list_tasks(p.ListTasksRequest(**params))

        if phase == 'continue':
            task = await client.get_task(p.GetTaskRequest(id=shared['jsTaskId']))
            assert task.context_id == shared['contextId']
            assert task.status.state == p.TASK_STATE_WORKING
            page = await listing(context_id=shared['contextId'], status=p.TASK_STATE_WORKING, history_length=0)
            assert [t.id for t in page.tasks] == [task.id]
            await expect_error(beta.get_task(p.GetTaskRequest(id=task.id)), TaskNotFoundError)
            request = p.SubscribeToTaskRequest(id=task.id)
            denied = beta.subscribe(request)
            await expect_error(anext(denied), TaskNotFoundError)
            await denied.aclose()
            stream = client.subscribe(request)
            first = await anext(stream)
            assert first.task.id == task.id
            assert any('Labor Fortschritt.' in text_of(a) for a in first.task.artifacts)
            replay_request = ParseDict({'message': {'messageId': shared['jsMessageId'], 'contextId': shared['contextId'], 'role': 'ROLE_USER', 'parts': [{'text': 'A2A_CROSS_CLIENT_JS'}]}}, p.SendMessageRequest())
            replay = client.send_message(replay_request)
            assert (await anext(replay)).task.id == task.id
            await replay.aclose()

            async def finish():
                state = None
                text = ''
                async for event in stream:
                    if event.HasField('status_update'):
                        state = event.status_update.status.state
                    if event.HasField('artifact_update'):
                        text = text_of(event.artifact_update.artifact)
                assert state == p.TASK_STATE_COMPLETED
                assert 'Antwort bestätigt.' in text

            completion = asyncio.create_task(finish())
            await http.post('http://model:8080/release')
            await completion
            assert (await stats())['calls'] - shared['baselineCalls'] == 1
            message_id = str(uuid4())
            request = ParseDict({'message': {'messageId': message_id, 'contextId': shared['contextId'], 'role': 'ROLE_USER', 'parts': [{'text': 'A2A_CROSS_CLIENT_PYTHON'}]}}, p.SendMessageRequest())
            stream = client.send_message(request)
            first = await anext(stream)
            assert first.HasField('task')
            python_task_id = first.task.id
            try:
                async for event in stream:
                    if event.HasField('artifact_update') and 'Labor Fortschritt.' in text_of(event.artifact_update.artifact):
                        break
                else:
                    raise AssertionError('Python task ended before preview')
            finally:
                await stream.aclose()
            assert (await stats())['calls'] - shared['baselineCalls'] == 2
            print(json.dumps({**shared, 'pythonTaskId': python_task_id, 'pythonMessageId': message_id, 'pythonClient': 'a2a-sdk==1.4.1', 'crossClientReplay': True, 'pythonReconnect': True}))
        elif phase == 'verify':
            params = dict(context_id=shared['contextId'], status=p.TASK_STATE_COMPLETED, page_size=1, include_artifacts=True, history_length=0)
            first = await listing(**params)
            assert first.total_size == 2 and len(first.tasks) == 1 and first.next_page_token
            second = await listing(**params, page_token=first.next_page_token)
            assert len(second.tasks) == 1 and not second.next_page_token
            assert {first.tasks[0].id, second.tasks[0].id} == {shared['jsTaskId'], shared['pythonTaskId']}
            for task in [first.tasks[0], second.tasks[0]]:
                assert any('Antwort bestätigt.' in text_of(a) for a in task.artifacts)
                assert len(task.history) == 0
            plain = await listing(context_id=shared['contextId'])
            assert all(len(task.artifacts) == 0 for task in plain.tasks)
            task = await client.get_task(p.GetTaskRequest(id=shared['pythonTaskId']))
            assert (await listing(context_id=shared['contextId'], status_timestamp_after=task.status.timestamp)).total_size == 1
            cutoff = type(task.status.timestamp)()
            cutoff.CopyFrom(task.status.timestamp)
            cutoff.nanos += 1
            assert (await listing(context_id=shared['contextId'], status_timestamp_after=cutoff)).total_size == 0
            assert (await beta.list_tasks(p.ListTasksRequest(context_id=shared['contextId']))).total_size == 0
            await expect_error(beta.get_task(p.GetTaskRequest(id=task.id)), TaskNotFoundError)
            await expect_error(beta.list_tasks(p.ListTasksRequest(**params, page_token=first.next_page_token)), InvalidParamsError)
            await expect_error(client.list_tasks(p.ListTasksRequest(page_size=101)), InvalidParamsError)
            terminal = client.subscribe(p.SubscribeToTaskRequest(id=task.id))
            await expect_error(anext(terminal), UnsupportedOperationError)
            await terminal.aclose()
            assert (await stats())['calls'] - shared['baselineCalls'] == 2
            print(json.dumps({'client': 'a2a-sdk==1.4.1', 'sameTasks': True, 'pagination': True, 'exactNanosecondCutoff': True, 'peerIsolation': True, 'errors': True, 'modelCallsDelta': 2}))
        else:
            raise AssertionError('unknown phase')
        await client.close()
        await beta.close()


asyncio.run(main())
