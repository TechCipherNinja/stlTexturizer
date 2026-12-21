"""Convert a float16 ONNX model to float32 for fast, reliable CPU inference.

ONNX Runtime's CPU provider has fast float32 kernels for everything, but only some
float16 ones. This rewrites the graph data types (weights, inputs, outputs, Cast targets
and constant tensors), keeping the network itself unchanged.

Usage: python fp16_to_fp32.py in.onnx out.onnx
"""
import os
import sys

import numpy as np
import onnx
from onnx import TensorProto, numpy_helper

F16, F32 = TensorProto.FLOAT16, TensorProto.FLOAT
DTYPE_ATTRS = {"to", "dtype"}  # Cast(to), RandomNormal/EyeLike/etc. (dtype)


def _tensor(t):
    if t.data_type == F16:
        arr = numpy_helper.to_array(t).astype(np.float32)
        new = numpy_helper.from_array(arr, t.name)
        t.CopyFrom(new)
        return 1
    return 0


def _value_info(vi):
    tt = vi.type.tensor_type
    if tt.elem_type == F16:
        tt.elem_type = F32
        return 1
    return 0


def convert_graph(g):
    n = 0
    for t in g.initializer:
        n += _tensor(t)
    for t in g.sparse_initializer:
        n += _tensor(t.values)
    for vi in list(g.input) + list(g.output) + list(g.value_info):
        n += _value_info(vi)
    for node in g.node:
        for attr in node.attribute:
            if attr.type == onnx.AttributeProto.TENSOR:
                n += _tensor(attr.t)
            elif attr.type == onnx.AttributeProto.TENSORS:
                for t in attr.tensors:
                    n += _tensor(t)
            elif attr.type == onnx.AttributeProto.GRAPH:
                n += convert_graph(attr.g)
            elif attr.type == onnx.AttributeProto.GRAPHS:
                for sub in attr.graphs:
                    n += convert_graph(sub)
            elif attr.type == onnx.AttributeProto.INT and attr.name in DTYPE_ATTRS and attr.i == F16:
                attr.i = F32
                n += 1
    return n


def convert(model):
    n = convert_graph(model.graph)
    for f in model.functions:
        for node in f.node:
            for attr in node.attribute:
                if attr.type == onnx.AttributeProto.INT and attr.name in DTYPE_ATTRS and attr.i == F16:
                    attr.i = F32
                    n += 1
                elif attr.type == onnx.AttributeProto.TENSOR:
                    n += _tensor(attr.t)
    return n


def main(src, dst):
    model = onnx.load(src, load_external_data=True)
    n = convert(model)
    data_name = os.path.basename(dst) + ".data"
    onnx.save(model, dst, save_as_external_data=True, all_tensors_to_one_file=True,
              location=data_name, size_threshold=1024)
    onnx.checker.check_model(dst)
    print("converted %d float16 items -> %s" % (n, dst))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
