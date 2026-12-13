"""Convert a local TAT-QA split to SFT JSONL in a user-selected directory."""

import argparse
import json
from pathlib import Path

import pandas as pd


def records(contexts):
    for context in contexts:
        table = pd.DataFrame(context['table']['table']).to_html(index=False, header=False)
        paragraphs = '\n\n    '.join(p['text'] for p in sorted(context['paragraphs'], key=lambda p: p['order']))
        for question in context['questions']:
            # This example uses single-span answers that need no unit conversion.
            answer = question['answer']
            if question['answer_type'] != 'span' or question['scale'] or len(answer) != 1:
                continue
            yield {
                'prompt': (
                    'Given a table and relevant text descriptions, answer the following question.\n\n'
                    f"Table:\n{table}\n\nParagraphs:\n    {paragraphs}\n\nQuestion: {question['question']}\n\nAnswer:"
                ),
                'completion': answer[0],
            }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='Original train or dev JSON from the dataset authors')
    parser.add_argument('output', type=Path, help='New .jsonl file on your own storage')
    args = parser.parse_args()
    if args.output.suffix != '.jsonl':
        parser.error('Choose a .jsonl output filename so the Ergo reader selects JSONL.')
    rows = [json.dumps(row, ensure_ascii=False) for row in records(json.loads(args.source.read_text(encoding='utf-8')))]
    if not rows:
        parser.error('No unscaled single-span questions found in this split.')
    with args.output.open('x', encoding='utf-8') as stream:
        stream.write('\n'.join(rows) + '\n')
    print(f'Wrote {len(rows)} records to {args.output}')


if __name__ == '__main__':
    main()
