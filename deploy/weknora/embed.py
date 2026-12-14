"""CPU-only OpenAI-compatible endpoint for the private WeKnora namespace."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import sys
sys.path.insert(0, "/run/techin-wk-embed/lib")
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

root = "/run/techin-wk-embed/"
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
model = ort.InferenceSession(root+"model.onnx", options, providers=["CPUExecutionProvider"])
tokenizer = Tokenizer.from_file(root+"tokenizer.json")
tokenizer.enable_padding()
tokenizer.enable_truncation(max_length=512)


def encode(texts):
    rows = tokenizer.encode_batch(texts)
    args = {"input_ids": [t.ids for t in rows], "attention_mask": [t.attention_mask for t in rows],
            "token_type_ids": [t.type_ids for t in rows]}
    result = model.run(None, {p.name: np.array(args[p.name], dtype=np.int64) for p in model.get_inputs()})[0]
    cls = result[:, 0, :] if result.ndim == 3 else result
    vectors = cls / np.maximum(np.linalg.norm(cls, axis=1, keepdims=True), 1e-12)
    return vectors.tolist(), sum(sum(t.attention_mask) for t in rows)


class API(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path not in ("/embeddings", "/v1/embeddings"):
            return self.send_error(404)
        try:
            size = int(self.headers.get("Content-Length", "-1"))
            if not 0 < size <= 1024*1024:
                return self.send_error(413)
            req = json.loads(self.rfile.read(size))
            inputs = req["input"]
            if isinstance(inputs, str):
                inputs = [inputs]
            if not isinstance(inputs, list) or not 0 < len(inputs) <= 128 or not all(isinstance(x, str) for x in inputs):
                return self.send_error(400)
            records = []
            count = 0
            for start in range(0, len(inputs), 4):
                vecs, tokens = encode(inputs[start:start+4])
                count += tokens
                for vec in vecs:
                    records.append(dict(object="embedding", index=len(records), embedding=vec))
            body = json.dumps(dict(object="list", data=records, model="bge-small-zh-v1.5",
                                   usage={"prompt_tokens": count, "total_tokens": count})).encode()
        except (ValueError, KeyError, TypeError):
            return self.send_error(400)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


HTTPServer(("127.0.0.1", 11441), API).serve_forever()
