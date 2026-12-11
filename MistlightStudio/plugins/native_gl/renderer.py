#!/usr/bin/env python3
"""Mistlight's optional Win32 OpenGL 4.6 renderer and snapshot service."""

import argparse
import base64
from collections import OrderedDict
from concurrent.futures import Future
from contextlib import ExitStack, contextmanager
from functools import lru_cache
from hashlib import sha256
from queue import Empty, Queue
import threading
import uuid
import ctypes
from ctypes import wintypes
import io
import json
import math
import os
import re
import struct
import time
import zipfile
from pathlib import Path

import msgpack
import numpy as np
from PIL import Image, ImageChops

# ============================================================================
# 1. Native Win32 WGL + OpenGL 4.6 Bindings (ctypes, zero pip dependencies)
# ============================================================================

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32
opengl32 = ctypes.windll.opengl32
kernel32 = ctypes.windll.kernel32

GL_FALSE, GL_TRUE = 0, 1
JOINTS = ("腰", "胸", "头", "左肩", "左肘", "左腕", "左髋", "左膝", "左踝",
          "右肩", "右肘", "右腕", "右髋", "右膝", "右踝")
GL_DEPTH_BUFFER_BIT, GL_COLOR_BUFFER_BIT = 0x00000100, 0x00004000
GL_TRIANGLES = 0x0004
GL_UNSIGNED_BYTE, GL_UNSIGNED_INT, GL_FLOAT = 0x1401, 0x1405, 0x1406
GL_DEPTH_TEST, GL_BLEND, GL_CULL_FACE = 0x0B71, 0x0BE2, 0x0B44
GL_LEQUAL, GL_LESS = 0x0203, 0x0201
GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA = 0x0302, 0x0303
GL_POLYGON_OFFSET_FILL, GL_MULTISAMPLE = 0x8037, 0x809D
GL_TEXTURE_2D, GL_TEXTURE_2D_MULTISAMPLE = 0x0DE1, 0x9100
GL_TEXTURE0 = 0x84C0
GL_TEXTURE_MAG_FILTER, GL_TEXTURE_MIN_FILTER = 0x2800, 0x2801
GL_TEXTURE_WRAP_S, GL_TEXTURE_WRAP_T = 0x2802, 0x2803
GL_TEXTURE_BORDER_COLOR, GL_TEXTURE_MAX_ANISOTROPY_EXT = 0x1004, 0x84FE
GL_NEAREST, GL_LINEAR, GL_LINEAR_MIPMAP_LINEAR = 0x2600, 0x2601, 0x2703
GL_REPEAT, GL_CLAMP_TO_EDGE, GL_CLAMP_TO_BORDER = 0x2901, 0x812F, 0x812D
GL_RED, GL_RGB, GL_RGBA = 0x1903, 0x1907, 0x1908
GL_SRGB8_ALPHA8, GL_RGBA8 = 0x8C43, 0x8058
GL_R16F, GL_RGB16F, GL_RGBA16F = 0x822D, 0x881B, 0x881A
GL_DEPTH_COMPONENT, GL_DEPTH_COMPONENT32F, GL_DEPTH24_STENCIL8 = 0x1902, 0x8CAC, 0x88F0
GL_PACK_ALIGNMENT, GL_UNPACK_ALIGNMENT = 0x0D05, 0x0CF5
GL_ARRAY_BUFFER, GL_ELEMENT_ARRAY_BUFFER, GL_STATIC_DRAW = 0x8892, 0x8893, 0x88E4
GL_VERTEX_SHADER, GL_FRAGMENT_SHADER = 0x8B31, 0x8B30
GL_COMPILE_STATUS, GL_LINK_STATUS = 0x8B81, 0x8B82
GL_FRAMEBUFFER, GL_READ_FRAMEBUFFER, GL_DRAW_FRAMEBUFFER = 0x8D40, 0x8CA8, 0x8CA9
GL_RENDERBUFFER = 0x8D41
GL_COLOR_ATTACHMENT0, GL_DEPTH_ATTACHMENT, GL_DEPTH_STENCIL_ATTACHMENT = 0x8CE0, 0x8D00, 0x821A
GL_FRAMEBUFFER_COMPLETE, GL_NONE = 0x8CD5, 0
GL_VENDOR, GL_RENDERER, GL_VERSION, GL_SHADING_LANGUAGE_VERSION = 0x1F00, 0x1F01, 0x1F02, 0x8B8C


class PIXELFORMATDESCRIPTOR(ctypes.Structure):
    _fields_ = [
        ("nSize", wintypes.WORD), ("nVersion", wintypes.WORD), ("dwFlags", wintypes.DWORD),
        ("iPixelType", wintypes.BYTE), ("cColorBits", wintypes.BYTE),
        ("cRedBits", wintypes.BYTE), ("cRedShift", wintypes.BYTE),
        ("cGreenBits", wintypes.BYTE), ("cGreenShift", wintypes.BYTE),
        ("cBlueBits", wintypes.BYTE), ("cBlueShift", wintypes.BYTE),
        ("cAlphaBits", wintypes.BYTE), ("cAlphaShift", wintypes.BYTE),
        ("cAccumBits", wintypes.BYTE), ("cAccumRedBits", wintypes.BYTE),
        ("cAccumGreenBits", wintypes.BYTE), ("cAccumBlueBits", wintypes.BYTE),
        ("cAccumAlphaBits", wintypes.BYTE), ("cDepthBits", wintypes.BYTE),
        ("cStencilBits", wintypes.BYTE), ("cAuxBuffers", wintypes.BYTE),
        ("iLayerType", wintypes.BYTE), ("bReserved", wintypes.BYTE),
        ("dwLayerMask", wintypes.DWORD), ("dwVisibleMask", wintypes.DWORD),
        ("dwDamageMask", wintypes.DWORD),
    ]


class POINT(ctypes.Structure):
    _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]


class MSG(ctypes.Structure):
    _fields_ = [
        ("hwnd", wintypes.HWND), ("message", wintypes.UINT),
        ("wParam", wintypes.WPARAM), ("lParam", wintypes.LPARAM),
        ("time", wintypes.DWORD), ("pt", POINT),
    ]


WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)


class WNDCLASSW(ctypes.Structure):
    _fields_ = [
        ("style", wintypes.UINT), ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int),
        ("hInstance", wintypes.HINSTANCE), ("hIcon", wintypes.HICON),
        ("hCursor", wintypes.HICON), ("hbrBackground", wintypes.HBRUSH),
        ("lpszMenuName", wintypes.LPCWSTR), ("lpszClassName", wintypes.LPCWSTR),
    ]


class GL:
    def __init__(self):
        c_int, c_uint, c_float = ctypes.c_int, ctypes.c_uint, ctypes.c_float
        c_void_p, c_char_p, c_ubyte, c_ssize_t = ctypes.c_void_p, ctypes.c_char_p, ctypes.c_ubyte, ctypes.c_ssize_t
        p_uint, p_int, p_float = ctypes.POINTER(c_uint), ctypes.POINTER(c_int), ctypes.POINTER(c_float)

        def bind11(name, restype, argtypes):
            fn = getattr(opengl32, name)
            fn.restype, fn.argtypes = restype, argtypes
            setattr(self, name, fn)

        bind11("glGetString", c_char_p, [c_uint])
        bind11("glGetError", c_uint, [])
        bind11("glGetIntegerv", None, [c_uint, p_int])
        bind11("glDeleteTextures", None, [c_int, p_uint])
        bind11("glViewport", None, [c_int, c_int, c_int, c_int])
        bind11("glClearColor", None, [c_float, c_float, c_float, c_float])
        bind11("glClear", None, [c_uint])
        bind11("glEnable", None, [c_uint])
        bind11("glDisable", None, [c_uint])
        bind11("glDepthFunc", None, [c_uint])
        bind11("glDepthMask", None, [c_ubyte])
        bind11("glBlendFunc", None, [c_uint, c_uint])
        bind11("glPolygonOffset", None, [c_float, c_float])
        bind11("glGenTextures", None, [c_int, p_uint])
        bind11("glBindTexture", None, [c_uint, c_uint])
        bind11("glTexImage2D", None, [c_uint, c_int, c_int, c_int, c_int, c_int, c_uint, c_uint, c_void_p])
        bind11("glTexParameteri", None, [c_uint, c_uint, c_int])
        bind11("glTexParameterfv", None, [c_uint, c_uint, p_float])
        bind11("glDrawElements", None, [c_uint, c_int, c_uint, c_void_p])
        bind11("glDrawArrays", None, [c_uint, c_int, c_int])
        bind11("glReadPixels", None, [c_int, c_int, c_int, c_int, c_uint, c_uint, c_void_p])
        bind11("glPixelStorei", None, [c_uint, c_int])
        bind11("glDrawBuffer", None, [c_uint])
        bind11("glReadBuffer", None, [c_uint])

        opengl32.wglGetProcAddress.restype = c_void_p
        opengl32.wglGetProcAddress.argtypes = [c_char_p]

        def bind_ext(name, restype, argtypes):
            ptr = opengl32.wglGetProcAddress(name.encode("ascii"))
            if ptr in (None, 0, 1, 2, 3, ctypes.c_void_p(-1).value):
                raise RuntimeError(f"OpenGL function not available: {name}")
            setattr(self, name, ctypes.WINFUNCTYPE(restype, *argtypes)(ptr))

        bind_ext("glActiveTexture", None, [c_uint])
        bind_ext("glGenSamplers", None, [c_int, p_uint])
        bind_ext("glSamplerParameteri", None, [c_uint, c_uint, c_int])
        bind_ext("glSamplerParameterfv", None, [c_uint, c_uint, p_float])
        bind_ext("glBindSampler", None, [c_uint, c_uint])
        bind_ext("glBlendFuncSeparate", None, [c_uint, c_uint, c_uint, c_uint])
        for kind in ("Buffers", "VertexArrays", "Framebuffers", "Renderbuffers"):
            bind_ext("glDelete" + kind, None, [c_int, p_uint])
        bind_ext("glGenerateMipmap", None, [c_uint])
        bind_ext("glGenBuffers", None, [c_int, p_uint])
        bind_ext("glBindBuffer", None, [c_uint, c_uint])
        bind_ext("glBufferData", None, [c_uint, c_ssize_t, c_void_p, c_uint])
        bind_ext("glGenVertexArrays", None, [c_int, p_uint])
        bind_ext("glBindVertexArray", None, [c_uint])
        bind_ext("glEnableVertexAttribArray", None, [c_uint])
        bind_ext("glVertexAttribPointer", None, [c_uint, c_int, c_uint, c_ubyte, c_int, c_void_p])
        bind_ext("glCreateShader", c_uint, [c_uint])
        bind_ext("glShaderSource", None, [c_uint, c_int, ctypes.POINTER(c_char_p), p_int])
        bind_ext("glCompileShader", None, [c_uint])
        bind_ext("glGetShaderiv", None, [c_uint, c_uint, p_int])
        bind_ext("glGetShaderInfoLog", None, [c_uint, c_int, p_int, c_char_p])
        bind_ext("glDeleteShader", None, [c_uint])
        bind_ext("glCreateProgram", c_uint, [])
        bind_ext("glAttachShader", None, [c_uint, c_uint])
        bind_ext("glLinkProgram", None, [c_uint])
        bind_ext("glGetProgramiv", None, [c_uint, c_uint, p_int])
        bind_ext("glGetProgramInfoLog", None, [c_uint, c_int, p_int, c_char_p])
        bind_ext("glUseProgram", None, [c_uint])
        bind_ext("glGetUniformLocation", c_int, [c_uint, c_char_p])
        bind_ext("glUniform1i", None, [c_int, c_int])
        bind_ext("glUniform1f", None, [c_int, c_float])
        bind_ext("glUniform2f", None, [c_int, c_float, c_float])
        bind_ext("glUniform3f", None, [c_int, c_float, c_float, c_float])
        bind_ext("glUniform4f", None, [c_int, c_float, c_float, c_float, c_float])
        bind_ext("glUniform3fv", None, [c_int, c_int, p_float])
        bind_ext("glUniformMatrix4fv", None, [c_int, c_int, c_ubyte, p_float])
        bind_ext("glGenFramebuffers", None, [c_int, p_uint])
        bind_ext("glBindFramebuffer", None, [c_uint, c_uint])
        bind_ext("glFramebufferTexture2D", None, [c_uint, c_uint, c_uint, c_uint, c_int])
        bind_ext("glCheckFramebufferStatus", c_uint, [c_uint])
        bind_ext("glTexImage2DMultisample", None, [c_uint, c_int, c_uint, c_int, c_int, c_ubyte])
        bind_ext("glBlitFramebuffer", None, [c_int, c_int, c_int, c_int, c_int, c_int, c_int, c_int, c_uint, c_uint])
        bind_ext("glGenRenderbuffers", None, [c_int, p_uint])
        bind_ext("glBindRenderbuffer", None, [c_uint, c_uint])
        bind_ext("glRenderbufferStorageMultisample", None, [c_uint, c_int, c_uint, c_int, c_int])
        bind_ext("glFramebufferRenderbuffer", None, [c_uint, c_uint, c_uint, c_uint])

    def integer(self, name):
        value = ctypes.c_int()
        self.glGetIntegerv(name, ctypes.byref(value))
        return value.value

    def delete(self, kind, ids):
        if ids:
            getattr(self, "glDelete" + kind)(len(ids), (ctypes.c_uint * len(ids))(*ids))

    def gen_one(self, gen_fn):
        v = ctypes.c_uint(0)
        gen_fn(1, ctypes.byref(v))
        return v.value

    def compile_program(self, vs_src: str, fs_src: str, label: str = "") -> int:
        def make_shader(stype, src):
            sh = self.glCreateShader(stype)
            raw = src.encode("utf-8")
            ptr, length = ctypes.c_char_p(raw), ctypes.c_int(len(raw))
            self.glShaderSource(sh, 1, ctypes.byref(ptr), ctypes.byref(length))
            self.glCompileShader(sh)
            ok = ctypes.c_int(0)
            self.glGetShaderiv(sh, GL_COMPILE_STATUS, ctypes.byref(ok))
            if not ok.value:
                buf = ctypes.create_string_buffer(8192)
                self.glGetShaderInfoLog(sh, 8192, None, buf)
                raise RuntimeError(f"Shader compile error ({label}):\n{buf.value.decode('utf-8', 'replace')}")
            return sh

        vs, fs = make_shader(GL_VERTEX_SHADER, vs_src), make_shader(GL_FRAGMENT_SHADER, fs_src)
        prog = self.glCreateProgram()
        self.glAttachShader(prog, vs)
        self.glAttachShader(prog, fs)
        self.glLinkProgram(prog)
        ok = ctypes.c_int(0)
        self.glGetProgramiv(prog, GL_LINK_STATUS, ctypes.byref(ok))
        self.glDeleteShader(vs)
        self.glDeleteShader(fs)
        if not ok.value:
            buf = ctypes.create_string_buffer(8192)
            self.glGetProgramInfoLog(prog, 8192, None, buf)
            raise RuntimeError(f"Program link error ({label}):\n{buf.value.decode('utf-8', 'replace')}")
        return prog


@contextmanager
def create_wgl_context(title="雾灯 · 原生 OpenGL 4.6"):
    width, height = 900, 950
    for name in ("DestroyWindow", "ReleaseCapture", "ShowWindow", "SetCapture",
                 "GetClientRect", "ReleaseDC", "UnregisterClassW"):
        getattr(user32, name).restype = wintypes.BOOL
    user32.DestroyWindow.argtypes = [wintypes.HWND]
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.SetCapture.argtypes = [wintypes.HWND]
    user32.SetCapture.restype = wintypes.HWND
    user32.ReleaseCapture.argtypes = []
    user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
    user32.UnregisterClassW.argtypes = [wintypes.LPCWSTR, wintypes.HINSTANCE]
    user32.PeekMessageW.argtypes = [ctypes.POINTER(MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]
    user32.TranslateMessage.argtypes = [ctypes.POINTER(MSG)]
    user32.DispatchMessageW.argtypes = [ctypes.POINTER(MSG)]
    user32.DispatchMessageW.restype = ctypes.c_ssize_t
    opengl32.wglDeleteContext.argtypes = [ctypes.c_void_p]
    opengl32.wglDeleteContext.restype = wintypes.BOOL
    opengl32.wglGetProcAddress.argtypes = [ctypes.c_char_p]
    opengl32.wglGetProcAddress.restype = ctypes.c_void_p
    user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user32.DefWindowProcW.restype = ctypes.c_ssize_t
    kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    kernel32.GetModuleHandleW.restype = ctypes.c_void_p
    user32.RegisterClassW.argtypes = [ctypes.POINTER(WNDCLASSW)]
    user32.RegisterClassW.restype = wintypes.ATOM
    user32.CreateWindowExW.argtypes = [
        wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
        ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
    ]
    user32.CreateWindowExW.restype = ctypes.c_void_p
    user32.GetDC.argtypes = [ctypes.c_void_p]
    user32.GetDC.restype = ctypes.c_void_p
    gdi32.ChoosePixelFormat.argtypes = [ctypes.c_void_p, ctypes.POINTER(PIXELFORMATDESCRIPTOR)]
    gdi32.ChoosePixelFormat.restype = ctypes.c_int
    gdi32.SetPixelFormat.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.POINTER(PIXELFORMATDESCRIPTOR)]
    gdi32.SetPixelFormat.restype = wintypes.BOOL
    gdi32.SwapBuffers.argtypes = [ctypes.c_void_p]
    gdi32.SwapBuffers.restype = wintypes.BOOL
    opengl32.wglCreateContext.restype = ctypes.c_void_p
    opengl32.wglCreateContext.argtypes = [ctypes.c_void_p]
    opengl32.wglMakeCurrent.restype = wintypes.BOOL
    opengl32.wglMakeCurrent.argtypes = [ctypes.c_void_p, ctypes.c_void_p]

    state = {
        "visible": False, "dirty": True, "dragging": False, "last_x": 0, "last_y": 0,
        "yaw": 0.0, "pitch": 0.0, "zoom": 1.0,
    }

    def wnd_proc(hwnd, msg, wparam, lparam):
        if msg == 0x0010 or (msg == 0x0100 and wparam == 0x1B):
            state["visible"] = state["dragging"] = False
            user32.ShowWindow(hwnd, 0)
            return 0
        if msg in (0x0005, 0x000F):  # WM_SIZE / WM_PAINT
            state["dirty"] = True
        elif msg == 0x0201:
            state["dragging"] = True
            user32.SetCapture(hwnd)
            state["last_x"] = ctypes.c_short(lparam & 0xFFFF).value
            state["last_y"] = ctypes.c_short((lparam >> 16) & 0xFFFF).value
            return 0
        elif msg == 0x0202:
            state["dragging"] = False
            user32.ReleaseCapture()
            return 0
        elif msg == 0x0215:  # WM_CAPTURECHANGED
            state["dragging"] = False
        elif msg == 0x0200 and state["dragging"]:
            x = ctypes.c_short(lparam & 0xFFFF).value
            y = ctypes.c_short((lparam >> 16) & 0xFFFF).value
            state["yaw"] += (x - state["last_x"]) * 0.007
            state["pitch"] = state["pitch"] + (y - state["last_y"]) * 0.005
            state["last_x"], state["last_y"] = x, y
            state["dirty"] = True
            return 0
        elif msg == 0x020A:
            delta = ctypes.c_short((wparam >> 16) & 0xFFFF).value
            state["zoom"] = max(0.4, min(2.4, state["zoom"] * (0.92 if delta > 0 else 1.08)))
            state["dirty"] = True
            return 0
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    wnd_proc_cb = WNDPROC(wnd_proc)
    hinst = kernel32.GetModuleHandleW(None)
    cls_name = f"MistNativeGL_{uuid.uuid4().hex}"
    wc = WNDCLASSW()
    wc.style = 0x0020
    wc.lpfnWndProc = wnd_proc_cb
    wc.hInstance = hinst
    wc.lpszClassName = cls_name
    if not user32.RegisterClassW(ctypes.byref(wc)):
        raise ctypes.WinError()

    hwnd = hdc = legacy = context = None
    try:
        hwnd = user32.CreateWindowExW(0, cls_name, title, 0x00CF0000,
                                     100, 50, width, height, None, None, hinst, None)
        if not hwnd:
            raise ctypes.WinError()
        hdc = user32.GetDC(hwnd)
        pfd = PIXELFORMATDESCRIPTOR()
        pfd.nSize, pfd.nVersion = ctypes.sizeof(pfd), 1
        pfd.dwFlags = 0x20 | 0x04 | 0x01
        pfd.cColorBits, pfd.cDepthBits, pfd.cStencilBits = 32, 24, 8
        pixel_format = gdi32.ChoosePixelFormat(hdc, ctypes.byref(pfd))
        if not pixel_format or not gdi32.SetPixelFormat(hdc, pixel_format, ctypes.byref(pfd)):
            raise RuntimeError("无法设置 WGL 像素格式")
        legacy = opengl32.wglCreateContext(hdc)
        if not legacy or not opengl32.wglMakeCurrent(hdc, legacy):
            raise RuntimeError("无法建立 WGL 上下文")
        address = opengl32.wglGetProcAddress(b"wglCreateContextAttribsARB")
        if address in (None, 1, 2, 3, ctypes.c_void_p(-1).value):
            raise RuntimeError("显卡驱动未提供 OpenGL 4.6 WGL 上下文")
        create = ctypes.WINFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
                                   ctypes.POINTER(ctypes.c_int))(address)
        attributes = (ctypes.c_int * 7)(0x2091, 4, 0x2092, 6, 0x9126, 1, 0)
        context = create(hdc, None, attributes)
        if not context or not opengl32.wglMakeCurrent(hdc, context):
            raise RuntimeError("无法启用 OpenGL 4.6 Core，请检查 GPU 驱动")
        opengl32.wglDeleteContext(legacy)
        legacy = None
        yield hwnd, hdc, GL(), state
    finally:
        opengl32.wglMakeCurrent(None, None)
        for handle in (context, legacy):
            if handle:
                opengl32.wglDeleteContext(handle)
        if hdc:
            user32.ReleaseDC(hwnd, hdc)
        if hwnd:
            user32.DestroyWindow(hwnd)
        user32.UnregisterClassW(cls_name, hinst)


# ============================================================================
# 2. Math, Card Parser, Body-Shape & Face-Sculpt Deformers (1:1 KKS/Mistlight)
# ============================================================================

def normalize(v):
    v = np.asarray(v, dtype=np.float32)
    n = np.linalg.norm(v)
    return v / n if n > 1e-8 else v


def mat4_identity():
    return np.eye(4, dtype=np.float32)


def mat4_translate(t):
    m = np.eye(4, dtype=np.float32)
    m[:3, 3] = t
    return m


def mat4_scale(s):
    m = np.eye(4, dtype=np.float32)
    if np.ndim(s) == 0:
        m[0, 0] = m[1, 1] = m[2, 2] = float(s)
    else:
        m[0, 0], m[1, 1], m[2, 2] = float(s[0]), float(s[1]), float(s[2])
    return m


def quat_to_mat3(q):
    x, y, z, w = float(q[0]), float(q[1]), float(q[2]), float(q[3])
    n = math.sqrt(x * x + y * y + z * z + w * w)
    if n > 1e-8:
        x, y, z, w = x / n, y / n, z / n, w / n
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ], dtype=np.float32)


def mat3_to_euler_yxz_rad(R):
    """Extract YXZ Euler angles (rx, ry, rz in radians) matching Three.js Euler.setFromRotationMatrix('YXZ')."""
    m13 = max(-1.0, min(1.0, float(R[1, 2])))
    rx = math.asin(-m13)
    if abs(m13) < 0.9999999:
        ry = math.atan2(float(R[0, 2]), float(R[2, 2]))
        rz = math.atan2(float(R[1, 0]), float(R[1, 1]))
    else:
        ry = math.atan2(-float(R[2, 0]), float(R[0, 0]))
        rz = 0.0
    return rx, ry, rz


def euler_yxz_mat3(rx_rad, ry_rad, rz_rad):
    cx, sx = math.cos(rx_rad), math.sin(rx_rad)
    cy, sy = math.cos(ry_rad), math.sin(ry_rad)
    cz, sz = math.cos(rz_rad), math.sin(rz_rad)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]], dtype=np.float32)
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], dtype=np.float32)
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]], dtype=np.float32)
    return (Ry @ Rx @ Rz).astype(np.float32)


def compose_trs(px, py, pz, rx_deg, ry_deg, rz_deg, sx, sy, sz):
    R = euler_yxz_mat3(math.radians(rx_deg), math.radians(ry_deg), math.radians(rz_deg))
    m = np.eye(4, dtype=np.float32)
    m[:3, :3] = R * np.array([sx, sy, sz], dtype=np.float32)[None, :]
    m[:3, 3] = [px, py, pz]
    return m


def compose_pqs(p, q, s):
    R = quat_to_mat3(q)
    m = np.eye(4, dtype=np.float32)
    m[:3, :3] = R * np.array(s, dtype=np.float32)[None, :]
    m[:3, 3] = p
    return m


def normal_mat3(m4):
    return np.linalg.inv(m4[:3, :3]).T.astype(np.float32)


def mat4_look_at(eye, target, up=(0.0, 1.0, 0.0)):
    eye, target, up = (np.asarray(value, np.float64) for value in (eye, target, up))
    z = eye - target
    z /= np.linalg.norm(z)
    x = np.cross(up, z)
    if not np.any(x):
        # Match Three.js lookAt when the camera is exactly on the up axis.
        z[0 if abs(up[2]) == 1 else 2] += 0.0001
        z /= np.linalg.norm(z)
        x = np.cross(up, z)
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    m = np.eye(4, dtype=np.float32)
    m[:3, :3] = (x, y, z)
    m[:3, 3] = -np.array([x, y, z]) @ eye
    return m


def mat4_perspective(fov_deg, aspect, near, far):
    f = 1.0 / math.tan(math.radians(fov_deg) * 0.5)
    m = np.zeros((4, 4), dtype=np.float32)
    m[0, 0], m[1, 1] = f / aspect, f
    m[2, 2] = (far + near) / (near - far)
    m[2, 3] = (2.0 * far * near) / (near - far)
    m[3, 2] = -1.0
    return m


def mat4_ortho(l, r, b, t, n, f):
    m = np.eye(4, dtype=np.float32)
    m[0, 0], m[1, 1], m[2, 2] = 2.0 / (r - l), 2.0 / (t - b), -2.0 / (f - n)
    m[0, 3], m[1, 3], m[2, 3] = -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n)
    return m


def gl_mat(m):
    return np.ascontiguousarray(m.T, dtype=np.float32)


def srgb_to_linear(rgb):
    return tuple(pow(max(0.0, min(1.0, float(c))), 2.2) for c in rgb[:3])


def is_stub_color(col):
    return isinstance(col, (list, tuple)) and len(col) >= 4 and all(abs(x - 0.5) < 0.002 for x in col[:4])


def card_rgb(col, default=(1.0, 1.0, 1.0)):
    if isinstance(col, (list, tuple)) and len(col) >= 3 and not is_stub_color(col):
        return (float(col[0]), float(col[1]), float(col[2]))
    return default


def read_kks_card(b):
    """Read the appended KK or KKS card data from the exported PNG bytes."""
    if not b.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("人物卡须为 PNG")
    p = 8
    while p + 12 <= len(b):
        n, t = struct.unpack(">I4s", b[p : p + 8])
        p += n + 12
        if t == b"IEND":
            break
    pos = p

    def take(k):
        nonlocal pos
        if k < 0 or k > len(b) - pos:
            raise ValueError("人物卡数据截断")
        r = b[pos : pos + k]
        pos += k
        return r

    def u32():
        return struct.unpack("<I", take(4))[0]

    def u64():
        return struct.unpack("<Q", take(8))[0]

    def rstr():
        n = 0
        for i in range(5):
            a = take(1)[0]
            n += (a & 127) << (7 * i)
            if not (a & 128):
                return take(n).decode("utf-8", "replace")
        raise RuntimeError("Corrupt KKS card string")

    def field():
        return take(u32())

    _prod = u32()
    magic = rstr()
    if magic not in ("【KoiKatuChara】", "【KoiKatuCharaSun】"):
        raise ValueError("仅支持 KK / KKS 人物卡")
    _ver = rstr()
    _face_png = field()
    idx = msgpack.unpackb(field(), raw=False)
    payload = take(u64())
    blocks = {e["name"]: payload[e["pos"] : e["pos"] + e["size"]] for e in idx["lstInfo"]}

    cb, cp, custom_items = blocks["Custom"], 0, []
    for _ in range(3):
        sz = struct.unpack("<I", cb[cp : cp + 4])[0]
        cp += 4
        custom_items.append(msgpack.unpackb(cb[cp : cp + sz], raw=False))
        cp += sz
    face, body, hair = custom_items
    param = msgpack.unpackb(blocks["Parameter"], raw=False)
    status = msgpack.unpackb(blocks["Status"], raw=False) if "Status" in blocks else {}
    coord_bins = msgpack.unpackb(blocks["Coordinate"], raw=False)
    if not 0 < len(coord_bins) <= 128:
        raise ValueError("人物卡套装目录无效")
    coords = []
    for raw_c in coord_bins:
        q = 0
        sz1 = struct.unpack("<I", raw_c[q : q + 4])[0]
        q += 4
        clothes = msgpack.unpackb(raw_c[q : q + sz1], raw=False)
        q += sz1
        sz2 = struct.unpack("<I", raw_c[q : q + 4])[0]
        q += 4
        acc = msgpack.unpackb(raw_c[q : q + sz2], raw=False)
        q += sz2
        enable_makeup, makeup = False, None
        if len(raw_c) - q >= 5:
            try:
                enable_makeup = (raw_c[q] == 1)
                q += 1
                sz3 = struct.unpack("<I", raw_c[q : q + 4])[0]
                q += 4
                makeup = msgpack.unpackb(raw_c[q : q + sz3], raw=False)
            except Exception:
                enable_makeup, makeup = False, None
        coords.append({"clothes": clothes, "accessories": acc, "enableMakeup": enable_makeup, "makeup": makeup})
    links = {}
    if "KKEx" in blocks:
        extra = msgpack.unpackb(blocks["KKEx"], raw=False, strict_map_key=False)
        resolver = extra.get("com.bepis.sideloader.universalautoresolver")
        if isinstance(resolver, list) and len(resolver) > 1 and isinstance(resolver[1], dict):
            for raw_link in resolver[1].get("info") or []:
                link = msgpack.unpackb(raw_link, raw=False, strict_map_key=False)
                if isinstance(link.get("ModID"), str) and isinstance(link.get("Property"), str):
                    links[link["Property"]] = f"{link['ModID'].lower()}|{link['CategoryNo']}|{link['Slot']}"
    name = " ".join(x for x in (param.get("lastname", ""), param.get("firstname", "")) if x) or "Character"
    return {"name": name, "parameter": param, "face": face, "body": body, "hair": hair,
            "coords": coords, "status": status, "links": links}


# --- Body-Shape Curves & Bust Chain (1:1 port of MistlightStudio/source/body-shape.js) ---

def _wrap_deg(a, b):
    return ((b - a + 180.0) % 360.0) - 180.0


class BodyCurves:
    def __init__(self, table):
        self.curves = {}
        for name, rec in (table or {}).items():
            samples = np.frombuffer(rec["v"], dtype=np.float32)
            rows = sorted(rec["rows"], key=lambda r: r[0])
            last = len(samples) // 9 - 1

            def sample(val, j, s=samples, l=last):
                x = max(0.0, min(1.0, float(val))) * l
                lo = int(math.floor(x))
                hi = min(l, lo + 1)
                f = x - lo
                a, b = float(s[lo * 9 + j]), float(s[hi * 9 + j])
                return a + _wrap_deg(a, b) * f if 3 <= j < 6 else a + (b - a) * f

            neutral = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0]
            for _, channels in rows:
                for j in channels:
                    neutral[j] = sample(0.5, j)
            self.curves[name] = (rows, neutral, sample)

    def has(self, name):
        return name in self.curves

    def evaluate(self, name, values):
        entry = self.curves.get(name)
        if not entry:
            return [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0]
        rows, neutral, sample = entry
        cur = list(neutral)
        for i, channels in rows:
            val = values[i] if i < len(values) and math.isfinite(values[i]) else 0.5
            for j in channels:
                cur[j] = sample(val, j)
        out = []
        for j, x in enumerate(cur):
            if j >= 6:
                out.append(x / neutral[j] if abs(neutral[j]) > 1e-7 else 1.0)
            elif j >= 3:
                out.append(_wrap_deg(neutral[j], x))
            else:
                out.append(x - neutral[j])
        return out


_DIRECT_BIND = {
    "spine02": ["spine02", "spine02_aid_berry"],
    "waist01": ["waist01", "berry"],
    "shoulder02": ["shoulder"],
    "arm01": ["arm02"],
    "arm02": ["arm02"],
    "arm03": ["arm03_blend01"],
    "forearm01": ["farm01"],
    "forearm02": ["farm02_blend01", "farm03"],
    "wrist": ["farm03"],
    "hand": ["farm03"],
}


def _shape_binding(name):
    part = re.sub(r"^cf_[sj]_", "", name.lower())
    m = re.search(r"_([lr])$", part)
    side = m.group(1).upper() if m else None
    if part.startswith("sk_"):
        return [part]
    if not name.lower().startswith("cf_s_"):
        return []
    stem = part[:-2] if side else part
    if re.match(r"^(thigh0[123]|leg0[12])$", stem):
        return [f"{stem}_{side}{'_blend01' if stem == 'thigh02' else ''}"]
    return _DIRECT_BIND.get(stem, [stem])


def _bust_role(name):
    m = re.match(r"^cf_[sj]_(bust0[123]|bnip015|bnip025|bnip0[12])_([lr])$", name.lower())
    return (m.group(1), m.group(2).upper()) if m else None


def _build_bust_rest_inv():
    W0 = compose_trs(0, 1.3204, -0.0168, 0, 0, 0, 1, 1, 1)
    out = {}
    for side in ("L", "R"):
        sgn = -1.0 if side == "L" else 1.0
        W1 = W0 @ compose_trs(sgn * 0.0576, 0.0027, 0.0455, -6, sgn * 21.04, 0, 1, 1, 1)
        W2 = W1 @ compose_trs(0, 0, 0.029, 0, 0, 0, 1, 1, 1)
        W3 = W2 @ compose_trs(0, 0, 0.026, 0, 0, 0, 1, 1, 1)
        W4 = W3 @ compose_trs(0, 0, 0.010, 0, 0, 0, 1, 1, 1)
        out[side] = {
            "bust01": np.linalg.inv(W1),
            "bust02": np.linalg.inv(W2),
            "bust03": np.linalg.inv(W3),
            "bnip01": np.linalg.inv(W4),
            "bnip015": np.linalg.inv(W4 @ compose_trs(0, 0, 0.0025, 0, 0, 0, 1, 1, 1)),
            "bnip02": np.linalg.inv(W4 @ compose_trs(0, 0, 0.007, 0, 0, 0, 1, 1, 1)),
            "bnip025": np.linalg.inv(W4 @ compose_trs(0, 0, 0.005, 0, 0, 0, 1, 1, 1)),
        }
    return out


_BUST_REST_INV = _build_bust_rest_inv()


def _build_bust_chain(curves: BodyCurves, values):
    ev = lambda n: curves.evaluate(n, values)
    d0a, d0b = ev("cf_a_bust00_aid03_sz"), ev("cf_a_bust00_aid02_sz")
    W0 = compose_trs(0, 1.3204, -0.0168 + d0a[2] + d0b[2], 0, 0, 0, 1, 1, 1)
    b1s, b2s, b3s = ev("cf_a_bust01_size"), ev("cf_a_bust02_size"), ev("cf_a_bust03_size")
    b1sh, b2sh, b3sh = ev("cf_a_bust01_shape1"), ev("cf_a_bust02_shape1"), ev("cf_a_bust03_shape1")
    bty, btz, brx = ev("cf_a_bust_ty"), ev("cf_a_bust_tz"), ev("cf_a_bust_rx")
    blry, dnip = ev("cf_a_bust_L_ry"), ev("cf_a_d_bnip01_size")
    n1s, n1 = ev("cf_a_bnip01_size"), ev("cf_a_bnip01")
    n15s, n2s, n2 = ev("cf_a_bnip015_size"), ev("cf_a_bnip02_size"), ev("cf_a_bnip02")
    mid_scale = [(1.0+n2s[j]*n2[j])*0.5 for j in (6,7,8)]
    out = {}
    for side in ("L", "R"):
        sgn, m = (-1.0, 1.0) if side == "L" else (1.0, -1.0)
        tx = ev(f"cf_a_bust_{side}_tx")
        ry = blry if side == "L" else ev("cf_a_bust_R_ry")
        L1 = compose_trs(
            sgn * 0.0576 + tx[0] + b1sh[0] * m,
            0.0027 + b1s[1] + bty[1],
            0.0455 + b1s[2] + bty[2] + btz[2] + brx[2] + blry[2] + b1sh[2],
            -6.0 + b1s[3] + brx[3],
            sgn * 21.04 + b1s[4] * m + ry[4] + b1sh[4] * m,
            b1sh[5] * m,
            b1s[6] * btz[6] * b1sh[6], b1s[7] * btz[7] * b1sh[7], b1s[8] * btz[8] * b1sh[8],
        )
        L2 = compose_trs(
            b2sh[0] * m, b2s[1], 0.029 + b2s[2] + b2sh[2],
            b2s[3], b2sh[4] * m, 0.0,
            b2s[6] * b2sh[6], b2s[7] * b2sh[7], b2s[8] * b2sh[8],
        )
        L3 = compose_trs(
            0.0, b3s[1] + b3sh[1], 0.026 + b3s[2] + b3sh[2],
            b3s[3], 0.0, 0.0,
            b3s[6] * b3sh[6], b3s[7] * b3sh[7], b3s[8] * b3sh[8],
        )
        L4 = compose_trs(0, 0, 0.010, 0, 0, 0, dnip[6], dnip[7], dnip[8])
        W1 = W0 @ L1
        W2 = W1 @ L2
        W3 = W2 @ L3
        W4 = W3 @ L4
        inv = _BUST_REST_INV[side]
        pack = lambda W: (W.astype(np.float32), normal_mat3(W))
        out[side] = {
            "bust01": pack(W1 @ inv["bust01"]),
            "bust02": pack(W2 @ inv["bust02"]),
            "bust03": pack(W3 @ inv["bust03"]),
            "bnip01": pack(W4 @ compose_trs(n1[0] * m, 0, n1s[2] + n1[2], 0, 0, 0, n1s[6] * n1[6], n1s[7] * n1[7], n1s[8] * n1[8]) @ inv["bnip01"]),
            "bnip015": pack(W4 @ compose_trs(0, 0, 0.0025 + n15s[2], 0, 0, 0, n15s[6], n15s[7], n15s[8]) @ inv["bnip015"]),
            "bnip02": pack(W4 @ compose_trs(0, 0, 0.007 + n2s[2] + n2[2], 0, 0, 0, n2s[6] * n2[6], n2s[7] * n2[7], n2s[8] * n2[8]) @ inv["bnip02"]),
            "bnip025": pack(W4 @ compose_trs(0, 0, 0.005 + 0.5*(n2s[2]+n2[2]), 0, 0, 0, *mid_scale) @ inv["bnip025"]),
        }
    return out


def apply_body_shape(pos, norm, sub, curves: BodyCurves, values, male=False):
    if "shapeIndices" not in sub or "shapeBones" not in sub or "sw" not in sub or not curves.curves:
        return pos, norm
    bust_chain = None
    transforms = []
    for bname, raw in sub["shapeBones"]:
        br = None if male else _bust_role(bname)
        if br:
            if bust_chain is None:
                bust_chain = _build_bust_chain(curves, values)
            rest = np.array(raw, dtype=np.float32).reshape(4, 4)
            frame = rest @ _BUST_REST_INV[br[1]][br[0]]
            matrix = (frame @ bust_chain[br[1]][br[0]][0] @ np.linalg.inv(frame)).astype(np.float32)
            transforms.append((matrix, normal_mat3(matrix)))
            continue
        names = [f"cf_a_{n}" for n in _shape_binding(bname) if curves.has(f"cf_a_{n}")]
        if not names:
            transforms.append(None)
            continue
        # Three.js fromArray(raw).transpose() == row-major 4x4 directly!
        rest = np.array(raw, dtype=np.float32).reshape(4, 4)
        inv = np.linalg.inv(rest)
        sign = -1.0 if bname.lower() == "cf_s_siri_r" else 1.0
        local = mat4_identity()
        for nm in names:
            x, y, z, rx, ry, rz, sx, sy, sz = curves.evaluate(nm, values)
            local = local @ compose_trs(x * sign, y, z, rx, ry * sign, rz * sign, sx, sy, sz)
        M = (rest @ local @ inv).astype(np.float32)
        transforms.append((M, normal_mat3(M)))

    if not any(transforms):
        return pos, norm

    idx = np.frombuffer(sub["shapeIndices"], dtype=np.uint16).reshape(-1, 4)
    ws = np.frombuffer(sub["sw"], dtype=np.float32).reshape(-1, 4)
    n = len(pos)
    p_h = np.concatenate([pos, np.ones((n, 1), dtype=np.float32)], axis=1)
    out_p = np.zeros_like(pos)
    out_n = np.zeros_like(norm)
    used = np.zeros((n, 1), dtype=np.float32)

    # Vectorize per valid shape bone index
    valid_ids = {i for i, t in enumerate(transforms) if t is not None}
    for k in range(4):
        col_i = idx[:, k]
        col_w = ws[:, k]
        for bi in np.unique(col_i):
            bi_int = int(bi)
            if bi_int not in valid_ids:
                continue
            mask = (col_i == bi_int) & (col_w > 1e-6)
            if not np.any(mask):
                continue
            M, NM = transforms[bi_int]
            w = col_w[mask, None]
            out_p[mask] += (p_h[mask] @ M[:3, :].T) * w
            out_n[mask] += (norm[mask] @ NM.T) * w
            used[mask] += w

    rem = np.maximum(0.0, 1.0 - used)
    out_p += pos * rem
    out_n += norm * rem
    lens = np.linalg.norm(out_n, axis=1, keepdims=True)
    out_n = np.where(lens > 1e-6, out_n / np.maximum(lens, 1e-6), norm)
    return out_p.astype(np.float32), out_n.astype(np.float32)


def compute_face_matrices(rig, shape_map, values):
    """1:1 port of MistlightStudio/source/native-face.js faceMatrices."""
    normal_m, shaped_m, adjusted_m = [], [], []
    for i, (name, parent, p, q, s) in enumerate(rig):
        base = compose_pqs(p, q, s)
        normal_m.append(base if parent < 0 else (normal_m[parent] @ base))
        pos = list(p)
        scale = list(s)
        R = quat_to_mat3(q)
        ex, ey, ez = mat3_to_euler_yxz_rad(R)
        curve = (shape_map or {}).get(name)
        if curve:
            samples = np.frombuffer(curve["v"], dtype=np.float32)
            last = len(samples) // 9 - 1
            axes = [pos[0], pos[1], pos[2], ex, ey, ez, scale[0], scale[1], scale[2]]
            for idx_row, channels in sorted(curve["rows"], key=lambda r: r[0]):
                val = values[idx_row] if idx_row < len(values) else 0.5
                t = max(0.0, min(1.0, float(val))) * last
                lo = int(math.floor(t))
                hi = min(last, lo + 1)
                f = t - lo
                for j in channels:
                    a, b = float(samples[lo * 9 + j]), float(samples[hi * 9 + j])
                    if 3 <= j < 6:
                        axes[j] = math.radians(a + _wrap_deg(a, b) * f)
                    else:
                        axes[j] = a + (b - a) * f
            pos = axes[0:3]
            R = euler_yxz_mat3(axes[3], axes[4], axes[5])
            scale = axes[6:9]
        changed = np.eye(4, dtype=np.float32)
        changed[:3, :3] = R * np.array(scale, dtype=np.float32)[None, :]
        changed[:3, 3] = pos
        shaped_m.append(changed if parent < 0 else (shaped_m[parent] @ changed))
        adjusted_m.append((shaped_m[i] @ np.linalg.inv(normal_m[i])).astype(np.float32))
    by_name = {rig[i][0].lower(): adjusted_m[i] for i in range(len(rig))}
    return adjusted_m, by_name


def warp_face_mesh(pos, norm, sub, matrices, by_name=None):
    if not matrices:
        return pos, norm
    sname = sub["name"].lower()
    # Irises (cf_Ohitomi_L02 / R02) have no per-vertex fi/fw; they follow cf_j_hitomi_tx_l / r directly!
    if "fi" not in sub or "fw" not in sub or len(sub["fi"]) == 0:
        if by_name and ("hitomi_l02" in sname or "hitomi_r02" in sname):
            bone_key = "cf_j_hitomi_tx_r" if "_r" in sname else "cf_j_hitomi_tx_l"
            M = by_name.get(bone_key)
            if M is not None:
                p_h = np.concatenate([pos, np.ones((len(pos), 1), dtype=np.float32)], axis=1)
                out_p = (p_h @ M[:3, :].T).astype(np.float32)
                out_n = (norm @ normal_mat3(M).T).astype(np.float32)
                lens = np.linalg.norm(out_n, axis=1, keepdims=True)
                out_n = np.where(lens > 1e-6, out_n / np.maximum(lens, 1e-6), norm)
                return out_p, out_n.astype(np.float32)
        return pos, norm

    ids = np.frombuffer(sub["fi"], dtype=np.uint16)
    ws = np.frombuffer(sub["fw"], dtype=np.float32)
    n = len(pos)
    k_per_v = len(ids) // n if (n > 0 and len(ids) % n == 0 and 1 <= len(ids) // n <= 4) else 4
    if len(ids) < n * k_per_v:
        pad = n * k_per_v - len(ids)
        ids = np.concatenate([ids, np.zeros(pad, dtype=np.uint16)])
        ws = np.concatenate([ws, np.zeros(pad, dtype=np.float32)])
    ids = ids[: n * k_per_v].reshape(n, k_per_v)
    ws = ws[: n * k_per_v].reshape(n, k_per_v)
    norm_mats = [normal_mat3(m) for m in matrices]

    p_h = np.concatenate([pos, np.ones((n, 1), dtype=np.float32)], axis=1)
    out_p = np.zeros_like(pos)
    out_n = np.zeros_like(norm)
    total = np.zeros((n, 1), dtype=np.float32)
    for k in range(k_per_v):
        col_i, col_w = ids[:, k], ws[:, k]
        for bi in np.unique(col_i):
            bi_int = int(bi)
            if bi_int >= len(matrices):
                continue
            mask = (col_i == bi_int) & (col_w > 1e-6)
            if not np.any(mask):
                continue
            w = col_w[mask, None]
            out_p[mask] += (p_h[mask] @ matrices[bi_int][:3, :].T) * w
            out_n[mask] += (norm[mask] @ norm_mats[bi_int].T) * w
            total[mask] += w
    m_ok = total[:, 0] > 0.001
    out_p[m_ok] /= total[m_ok]
    out_p[~m_ok] = pos[~m_ok]
    out_n[m_ok] /= total[m_ok]
    out_n[~m_ok] = norm[~m_ok]
    lens = np.linalg.norm(out_n, axis=1, keepdims=True)
    out_n = np.where(lens > 1e-6, out_n / np.maximum(lens, 1e-6), norm)
    return out_p.astype(np.float32), out_n.astype(np.float32)


def compute_skeleton_pose(anchors, curves: BodyCurves, body_vals, pose):
    """The Studio's 15 local FK joints, including its ungrounded authored offsets."""
    joint_names = [
        "cf_j_waist01", "cf_j_spine02", "cf_j_head",
        "cf_j_arm00_l", "cf_j_forearm01_l", "cf_j_hand_l",
        "cf_j_thigh00_l", "cf_j_leg01_l", "cf_j_leg03_l",
        "cf_j_arm00_r", "cf_j_forearm01_r", "cf_j_hand_r",
        "cf_j_thigh00_r", "cf_j_leg01_r", "cf_j_leg03_r",
    ]
    parents = [-1, 0, 1, 1, 3, 4, 0, 6, 7, 1, 9, 10, 0, 12, 13]
    rest = [np.array(anchors[n], dtype=np.float32) for n in joint_names]

    arm_deg = math.degrees(1.27)
    rot_deg = {
        3: (0.0, 0.0, arm_deg),
        9: (0.0, 0.0, -arm_deg),
    }

    fig_scale = curves.evaluate("cf_a_height", body_vals)[7] if curves.has("cf_a_height") else 1.0
    head_scale = curves.evaluate("cf_a_head", body_vals)[6] if curves.has("cf_a_head") else 1.0
    sh_eval = curves.evaluate("cf_a_shoulder", body_vals) if curves.has("cf_a_shoulder") else [0]*6 + [1, 1, 1]
    hip_l_dx = curves.evaluate("cf_a_thigh01_L_aid", body_vals)[0] if curves.has("cf_a_thigh01_L_aid") else 0.0
    hip_r_dx = curves.evaluate("cf_a_thigh01_R_aid", body_vals)[0] if curves.has("cf_a_thigh01_R_aid") else 0.0

    world = [None] * 15
    skin = [None] * 15
    root_scale = mat4_scale(fig_scale)
    bones, offsets = pose.get("bones", {}), pose.get("offsets")
    offsets = offsets if isinstance(offsets, dict) else None

    for i in range(15):
        p = parents[i]
        rel = rest[i].copy() if p < 0 else (rest[i] - rest[p]).copy()
        if i == 3:  # left shoulder
            rel[0] = -abs(rest[3][0]) * sh_eval[6]
            rel[1] = rest[3][1] - rest[1][1] + sh_eval[1]
        elif i == 9:  # right shoulder
            rel[0] = abs(rest[9][0]) * sh_eval[6]
            rel[1] = rest[9][1] - rest[1][1] + sh_eval[1]
        elif i == 6:  # left hip
            rel[0] = rest[6][0] + hip_l_dx
        elif i == 12:  # right hip
            rel[0] = rest[12][0] + hip_r_dx

        rx, ry, rz = rot_deg.get(i, (0.0, 0.0, 0.0))
        sc = head_scale if i == 2 else 1.0
        name = JOINTS[i]
        if offsets is not None:
            rel += finite_vector(offsets.get(name, offsets.get(joint_names[i])), 3, (0, 0, 0))
        quaternion = bones.get(name, bones.get(joint_names[i]))
        if quaternion is None:
            local = compose_trs(*rel, rx, ry, rz, sc, sc, sc)
        else:
            q = finite_vector(quaternion, 4, (0, 0, 0, 1))
            local = compose_pqs(rel, normalize(q) if np.any(q) else (0, 0, 0, 1), (sc, sc, sc))
        world[i] = (root_scale @ local) if p < 0 else (world[p] @ local)
        skin[i] = world[i] @ mat4_translate(-rest[i])

    if offsets is not None:
        support_clearance = (
            (8, 0.084), (14, 0.084),
            (7, 0.055), (13, 0.055),
            (0, 0.090), (1, 0.110), (2, 0.090),
            (5, 0.045), (11, 0.045),
        )
        min_support = min(float(world[idx][1, 3]) - pad * fig_scale for idx, pad in support_clearance)
        if min_support < 0.0:
            shift = mat4_translate([0.0, -min_support, 0.0])
            world = [shift @ m for m in world]
            skin = [shift @ m for m in skin]
        return world, skin, rest, fig_scale
    # Studio grounds edited FK poses without authored offsets.
    ankle_y = min(float(world[8][1, 3]), float(world[14][1, 3]))
    dy = 0.084 * fig_scale - ankle_y
    shift = mat4_translate([0.0, dy, 0.0])
    world = [shift @ m for m in world]
    skin = [shift @ m for m in skin]
    return world, skin, rest, fig_scale


def apply_lbs(pos, norm, si, sw, skin_mats):
    n = len(pos)
    skin_arr = np.stack(skin_mats, axis=0)
    p_h = np.concatenate([pos, np.ones((n, 1), dtype=np.float32)], axis=1)
    out_p = np.zeros((n, 3), dtype=np.float32)
    out_n = np.zeros((n, 3), dtype=np.float32)
    w_sum = np.zeros((n, 1), dtype=np.float32)
    for k in range(4):
        idx = si[:, k]
        w = sw[:, k : k + 1]
        M = skin_arr[idx]
        out_p += np.einsum("nij,nj->ni", M[:, :3, :], p_h) * w
        out_n += np.einsum("nij,nj->ni", M[:, :3, :3], norm) * w
        w_sum += w
    mask = w_sum[:, 0] > 1e-4
    out_p[mask] /= w_sum[mask]
    out_p[~mask] = pos[~mask]
    out_n[~mask] = norm[~mask]
    lens = np.linalg.norm(out_n, axis=1, keepdims=True)
    out_n = np.where(lens > 1e-6, out_n / np.maximum(lens, 1e-6), norm)
    return out_p.astype(np.float32), out_n.astype(np.float32)


# ============================================================================
# 3. Mistassets Loader + Card-Driven Face / Iris / Sclera Compositor
# ============================================================================

BASE_BANK = "人物部件.mistassets"
BUILTIN_BANKS = ("KKS_全量基础与服发.mistassets", "KKS_全量配件.mistassets")
ROOT = Path(__file__).resolve().parents[2]
GAME_ROOT = Path("D:/H/kks/KoikatuSunshine")
MAX_CARD_BYTES = 24 * 1024 * 1024
MAX_CARD_BASE64 = 4 * ((MAX_CARD_BYTES + 2) // 3)


def discover_assets():
    paths = {}
    for folder in (ROOT / "原生资源", ROOT / "app/banks", ROOT / "banks"):
        for path in sorted(folder.glob("*.mistassets")):
            paths.setdefault(path.name, path.resolve())
    return paths


def select_assets(available, names=None):
    if names is None:
        names = [name for name in BUILTIN_BANKS if name in available]
    if not isinstance(names, list) or len(names) > 64 or any(not isinstance(n, str) for n in names):
        raise ValueError("素材包清单无效")
    names = list(dict.fromkeys([BASE_BANK, *names]))
    missing = [name for name in names if name not in available]
    if missing:
        raise ValueError("原生插件找不到当前启用的素材包：" + "、".join(missing))
    return tuple(available[name] for name in names)


def png_output_path(path):
    path = Path(path).resolve()
    if path.suffix.lower() != ".png" or path.is_relative_to(GAME_ROOT.resolve()):
        raise ValueError("请选择游戏安装目录以外的 PNG 保存位置")
    return path


class AssetPool:
    """Ordered v3/v4 layers. V4 only opens a model or texture on demand."""
    def __init__(self, paths=None):
        self._files = ExitStack()
        self._models = {}
        self._textures = {}
        self.db = {"models": self, "anchors": {}}
        self._model = lru_cache(maxsize=80)(self._load_model)
        self.load_pil = lru_cache(maxsize=64)(self._load_pil)
        try:
            for path in (select_assets(discover_assets()) if paths is None else paths):
                archive = self._files.enter_context(zipfile.ZipFile(path))
                indexed = "manifest.msgpack" in archive.NameToInfo
                index = self.read_msgpack(archive, "manifest.msgpack" if indexed else "meshes.msgpack",
                                          4 * 1024**2 if indexed else 400 * 1024**2)
                if index.get("format") != ("mist-native-4" if indexed else "mist-native-3"):
                    raise ValueError(f"不支持的原生资源包格式：{path.name}")
                if tuple(index["joints"]) != JOINTS:
                    raise ValueError(f"素材包的关节索引不兼容：{path.name}")
                if indexed:
                    for row in index["catalog"]:
                        if row[10]:
                            self._models[row[0]] = (None, {"empty": True, "meshes": []})
                for key, model in index["models"].items():
                    previous = self._models.get(key)
                    if previous and not indexed:
                        if previous[0] and key.startswith("base|"):
                            continue
                        if previous[0] is None:
                            old = previous[1]
                            if old.get("skinMaps") and not model.get("skinMaps"):
                                continue
                            def has_line(item):
                                return any("lm" in pt for mesh in item["meshes"] for pt in mesh["parts"])
                            if key.startswith("base|100|") and has_line(old) and not has_line(model):
                                continue
                    self._models[key] = (archive, model) if indexed else (None, model)
                for name in archive.NameToInfo:
                    if name.startswith("tex/") and name.endswith(".png"):
                        self._textures[name] = archive
                for key, value in index["anchors"].items():
                    self.db["anchors"].setdefault(key, value)
                for key in ("faceTex", "faceDetail", "faceLine", "bodyTex", "bodyDetail", "bodyLine"):
                    if index.get(key) and (indexed or not self.db.get(key)):
                        self.db[key] = index[key]
        except BaseException:
            self.close()
            raise

    @staticmethod
    def read_msgpack(archive, name, limit):
        if archive.getinfo(name).file_size > limit:
            raise ValueError(f"素材条目超出大小上限：{name}")
        return msgpack.unpackb(archive.read(name), raw=False, strict_map_key=False)

    def close(self):
        self._model.cache_clear()
        self.load_pil.cache_clear()
        self._files.close()

    def __contains__(self, key):
        return key in self._models

    def __getitem__(self, key):
        return self._model(key)

    def get(self, key, default=None):
        return self[key] if key in self else default

    def _load_model(self, key):
        archive, item = self._models[key]
        return self.read_msgpack(archive, f"models/{item}.msgpack", 96 * 1024**2) if archive else item

    def _load_pil(self, tex_hash):
        if not tex_hash:
            return None
        name = f"tex/{tex_hash}.png"
        archive = self._textures.get(name)
        if not archive:
            return None
        if archive.getinfo(name).file_size > 96 * 1024**2:
            raise ValueError("素材纹理超出大小上限")
        with Image.open(io.BytesIO(archive.read(name))) as img:
            if img.width * img.height > 4096**2:
                raise ValueError("素材纹理分辨率超出上限")
            return img.convert("RGBA")

    def model_img(self, key):
        m = self.get(key)
        return self.load_pil(m.get("image")) if m else None

    def face_overlay(self, card, suit):
        size = 1024
        out = Image.new("RGBA", (size, size))

        f = card["face"]
        coord = card["coords"][suit]
        coordinate_makeup = coord.get("enableMakeup") and coord.get("makeup")
        makeup = coordinate_makeup or f.get("baseMakeup") or {}
        prefix = f"outfit{suit}." if coordinate_makeup else ""
        for cat, key, src in [(401, "eyeshadow", makeup), (402, "cheek", makeup), (403, "lip", makeup), (404, "lipLine", f)]:
            slot = src.get(key + "Id", 0)
            prop = f"{prefix}ChaFileMakeup.{key}Id" if cat != 404 else "ChaFileFace.lipLineId"
            tex = self.model_img(card_model_key(card, prop, cat, slot))
            if tex is None:
                continue
            tex = tex.resize((size, size), Image.LANCZOS)
            col = src.get(key + "Color", [1.0, 0.7, 0.7, 0.5])
            cr, cg, cb = [int(max(0.0, min(1.0, x)) * 255) for x in col[:3]]
            ca = np.clip(float(col[3]) * (1.35 if cat == 402 else 1.0), 0.0, 1.0) if len(col) > 3 else 1.0
            alpha = tex.split()[3].point(lambda v: int(v * ca))
            stamp = Image.new("RGBA", (size, size), (cr, cg, cb, 255))
            stamp.putalpha(alpha)
            out = Image.alpha_composite(out, stamp)
        return out

    def composite_iris(self, card, right=False):
        size = 512
        f = card["face"]
        pupil = (f.get("pupil") or [{}])[1 if right and len(f.get("pupil", [])) > 1 else 0]
        pid = pupil.get("id", 0)
        base = self.model_img(f"base|408|{pid}") or self.model_img("base|408|0")
        if base is None:
            return None
        base = base.resize((size, size), Image.LANCZOS)
        pcol = card_rgb(pupil.get("baseColor"), (0.45, 0.82, 0.90))
        pr, pg, pb = [int(max(0.0, min(1.0, c)) * 255) for c in pcol]
        out = ImageChops.multiply(base, Image.new("RGBA", (size, size), (pr, pg, pb, 255)))
        base_alpha = base.split()[3]
        out.putalpha(base_alpha)
        base_a_np = np.array(base_alpha, dtype=np.float32) / 255.0

        # Iris secondary gradient mask (exact native.js paintTexture formula)
        gid = pupil.get("gradMaskId", 0)
        grad = self.model_img(f"base|409|{gid}") or self.model_img("base|409|0")
        if grad is not None:
            grad = grad.resize((size, size), Image.LANCZOS)
            dy = int(((pupil.get("gradOffsetY", 0.5) - 0.5) * size * 0.18))
            shifted = Image.new("RGBA", (size, size), (0, 0, 0, 0))
            shifted.paste(grad, (0, dy))
            g_arr = np.array(shifted, dtype=np.float32)
            lum = g_arr[:, :, 0] / 255.0
            scol = card_rgb(pupil.get("subColor"), (0.60, 0.55, 0.85))
            blend = float(pupil.get("gradBlend", 0.55))
            ov = np.zeros((size, size, 4), dtype=np.uint8)
            ov[:, :, 0] = int(scol[0] * 255)
            ov[:, :, 1] = int(scol[1] * 255)
            ov[:, :, 2] = int(scol[2] * 255)
            ov[:, :, 3] = np.clip(lum * blend * base_a_np * 255.0, 0, 255).astype(np.uint8)
            out = Image.alpha_composite(out, Image.fromarray(ov, "RGBA"))

        # Top iris depth shadow for vivid anime depth
        shade = np.zeros((size, size, 4), dtype=np.uint8)
        ys = np.linspace(0.0, 1.0, size, dtype=np.float32)[:, None]
        w = np.clip(1.0 - (ys - 0.06) / 0.46, 0.0, 1.0) * (ys >= 0.01)
        shade[:, :, 0], shade[:, :, 1], shade[:, :, 2] = 48, 26, 92
        shade[:, :, 3] = (w * 0.62 * base_a_np * 255.0).astype(np.uint8)
        out = Image.alpha_composite(out, Image.fromarray(shade, "RGBA"))

        # Dual eye highlights
        if not card.get("status", {}).get("hideEyesHighlight", False):
            for cat, id_k, col_k, x_k, y_k in [
                (410, "hlUpId", "hlUpColor", "hlUpX", "hlUpY"),
                (411, "hlDownId", "hlDownColor", "hlDownX", "hlDownY"),
            ]:
                hl = self.model_img(f"base|{cat}|{f.get(id_k, 0)}")
                if hl is None:
                    continue
                hl = hl.resize((size, size), Image.LANCZOS)
                hc = f.get(col_k, [1.0, 1.0, 1.0, 0.9])
                hr, hg, hb = [int(max(0.0, min(1.0, x)) * 255) for x in hc[:3]]
                ha = float(hc[3]) if len(hc) > 3 else 0.9
                dx = int((float(f.get(x_k, 0.5)) - 0.5) * size * 0.12)
                dy = int((float(f.get(y_k, 0.5)) - 0.5) * size * 0.12)
                stamp = Image.new("RGBA", (size, size), (hr, hg, hb, 255))
                stamp.putalpha(hl.split()[3].point(lambda v: int(v * ha)))
                layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
                layer.paste(stamp, (dx, dy))
                out = Image.alpha_composite(out, layer)
        return out

    def composite_sclera(self, card):
        size = 512
        f = card["face"]
        wcol = card_rgb(f.get("whiteBaseColor"), (0.96, 0.95, 0.94))
        out = Image.new("RGBA", (size, size), (int(wcol[0] * 255), int(wcol[1] * 255), int(wcol[2] * 255), 255))
        sh = self.model_img(f"base|407|{f.get('whiteId', 0)}")
        scol = f.get("whiteSubColor")
        if sh is not None and not is_stub_color(scol):
            sh = sh.resize((size, size), Image.LANCZOS)
            sr, sg, sb = [int(max(0.0, min(1.0, x)) * 255) for x in scol[:3]]
            sa = float(scol[3]) if len(scol) > 3 else 0.5
            stamp = Image.new("RGBA", (size, size), (sr, sg, sb, 255))
            stamp.putalpha(sh.split()[3].point(lambda v: int(v * sa * 0.65)))
            out = Image.alpha_composite(out, stamp)
        return out


# ============================================================================
# 4. GLSL 4.60 Shaders (Shadow, G-Buffer, SSAO, Bilateral Blur, PBR/SSS/Body,
#    Kajiya-Kay Hair, Backdrop, Floor, Bloom, ACES Filmic Composite)
# ============================================================================

COVERAGE_GLSL = """
uniform sampler2D uCoverage;
uniform float uUseCoverage;
void clipCoverage(vec2 uv) {
    if (uUseCoverage > 0.5 && texture(uCoverage, uv).r < 0.5) discard;
}
"""

PCSS_GLSL = """
uniform sampler2D uShadowMap;
uniform sampler2DShadow uShadowCompare;
uniform mat4 uLightVP;
uniform vec3 uShadowScale; // world units per texel (xy) and projection depth range
uniform float uShadowSoftness;
vec2 vogel(int i, int count, float angle) {
    float a = float(i) * 2.39996323 + angle;
    return sqrt((float(i) + 0.5) / float(count)) * vec2(cos(a), sin(a));
}
float shadowVisibility(vec3 position, vec3 normal, float ndotl) {
    vec2 texel = 1.0 / vec2(textureSize(uShadowMap, 0));
    float facing = clamp(ndotl, 0.0, 1.0);
    float worldTexel = max(uShadowScale.x, uShadowScale.y);
    position += normal * worldTexel * mix(1.75, 0.55, facing);
    vec3 coord = (uLightVP * vec4(position, 1.0)).xyz * 0.5 + 0.5;
    if (any(lessThanEqual(coord, vec3(0.0))) || any(greaterThanEqual(coord, vec3(1.0)))) return 1.0;
    float slope = min(3.0, sqrt(max(0.0, 1.0 - facing * facing)) / max(0.22, facing));
    float bias = worldTexel * (0.32 + 0.40 * slope) / uShadowScale.z;
    float receiver = coord.z - bias;
    float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float angle = 6.2831853 * noise;
    float searchWorld = 0.003 + coord.z * uShadowScale.z * 0.025;
    float search = clamp(searchWorld * uShadowSoftness / worldTexel, 2.0, 30.0);
    float depthSum = 0.0;
    float blockers = 0.0;
    for (int i = 0; i < 8; ++i) {
        float d = texture(uShadowMap, coord.xy + vogel(i, 8, angle) * texel * search).r;
        if (d < receiver) {
            depthSum += d;
            blockers += 1.0;
        }
    }
    float center = texture(uShadowMap, coord.xy).r;
    if (blockers == 0.0 && center >= receiver) return 1.0;
    float blocker = blockers > 0.0 ? depthSum / blockers : center;
    float separation = max(0.0, receiver - blocker) * uShadowScale.z;
    // A directional emitter has a fixed angular radius. Penumbra grows with separation.
    float radius = clamp(0.9 + separation * 0.075 * uShadowSoftness / worldTexel, 0.9, 30.0);
    float visibility = 0.0;
    for (int i = 0; i < 24; ++i) {
        vec2 sampleUV = coord.xy + vogel(i, 24, angle + 0.7) * texel * radius;
        visibility += texture(uShadowCompare, vec3(sampleUV, receiver));
    }
    return visibility / 24.0;
}
"""

VS_SHADOW = """#version 460 core
layout(location=0) in vec3 aPos;
layout(location=2) in vec2 aUV;
uniform mat4 uLightVP;
uniform mat4 uModel;
out vec2 vUV;
void main() {
    vUV = aUV;
    gl_Position = uLightVP * uModel * vec4(aPos, 1.0);
}
"""

FS_SHADOW = "#version 460 core\n" + COVERAGE_GLSL + """
in vec2 vUV;
uniform sampler2D uMainTex;
uniform float uUseMain;
uniform float uCutoff;
void main() {
    clipCoverage(vUV);
    if (uUseMain > 0.5 && uCutoff > 0.001) {
        if (texture(uMainTex, vUV).a <= uCutoff) discard;
    }
}
"""

VS_GBUFFER = """#version 460 core
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aUV;
uniform mat4 uModel, uView, uProj;
out vec3 vViewNorm;
out vec2 vUV;
void main() {
    vec4 vp = uView * uModel * vec4(aPos, 1.0);
    vViewNorm = normalize(mat3(uView) * transpose(inverse(mat3(uModel))) * aNorm);
    vUV = aUV;
    gl_Position = uProj * vp;
}
"""

FS_GBUFFER = "#version 460 core\n" + COVERAGE_GLSL + """
in vec3 vViewNorm;
in vec2 vUV;
uniform sampler2D uMainTex;
uniform float uUseMain, uCutoff;
layout(location=0) out vec4 oNormal;
void main() {
    clipCoverage(vUV);
    if (uUseMain > 0.5 && uCutoff > 0.001) {
        if (texture(uMainTex, vUV).a <= uCutoff) discard;
    }
    vec3 n = normalize(vViewNorm) * (gl_FrontFacing ? 1.0 : -1.0);
    oNormal = vec4(n * 0.5 + 0.5, 1.0);
}
"""

VS_FULLSCREEN = """#version 460 core
out vec2 vUV;
void main() {
    vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
    vUV = p * 0.5 + 0.5;
    gl_Position = vec4(p, 0.0, 1.0);
}
"""

FS_SSAO = """#version 460 core
in vec2 vUV;
out float oAO;
uniform sampler2D uDepthTex, uNormalTex, uNoiseTex;
uniform vec3 uSamples[32];
uniform mat4 uProj, uInvProj;
uniform vec2 uNoiseScale;
uniform float uRadius, uBias;

vec3 reconstructViewPos(vec2 uv, float depth) {
    vec4 ndc = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    vec4 vp = uInvProj * ndc;
    return vp.xyz / vp.w;
}

void main() {
    float depth = texture(uDepthTex, vUV).r;
    if (depth >= 0.99995) { oAO = 1.0; return; }
    vec3 fragPos = reconstructViewPos(vUV, depth);
    vec3 N = normalize(texture(uNormalTex, vUV).rgb * 2.0 - 1.0);
    vec3 randVec = normalize(texture(uNoiseTex, vUV * uNoiseScale).rgb * 2.0 - 1.0);
    vec3 T = normalize(randVec - N * dot(randVec, N));
    vec3 B = cross(N, T);
    mat3 TBN = mat3(T, B, N);

    float occ = 0.0;
    for (int i = 0; i < 32; ++i) {
        vec3 sp = fragPos + (TBN * uSamples[i]) * uRadius;
        vec4 offset = uProj * vec4(sp, 1.0);
        offset.xyz /= offset.w;
        vec2 suv = offset.xy * 0.5 + 0.5;
        if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) continue;
        float sd = texture(uDepthTex, suv).r;
        vec3 sPos = reconstructViewPos(suv, sd);
        float rangeCheck = smoothstep(0.0, 1.0, uRadius / (abs(fragPos.z - sPos.z) + 1e-5));
        occ += (sPos.z >= sp.z + uBias ? 1.0 : 0.0) * rangeCheck;
    }
    oAO = pow(clamp(1.0 - (occ / 32.0), 0.0, 1.0), 1.45);
}
"""

FS_SSAO_BLUR = """#version 460 core
in vec2 vUV;
out float oAO;
uniform sampler2D uSSAOTex, uDepthTex;
uniform vec2 uTexelSize;
void main() {
    float centerD = texture(uDepthTex, vUV).r;
    if (centerD >= 0.99995) { oAO = 1.0; return; }
    float sum = 0.0, wSum = 0.0;
    for (int x = -2; x <= 2; ++x) {
        for (int y = -2; y <= 2; ++y) {
            vec2 off = vec2(float(x), float(y)) * uTexelSize;
            float d = texture(uDepthTex, vUV + off).r;
            float w = exp(-float(x * x + y * y) * 0.18) * exp(-abs(d - centerD) * 900.0);
            sum += texture(uSSAOTex, vUV + off).r * w;
            wSum += w;
        }
    }
    oAO = sum / max(wSum, 1e-5);
}
"""

FS_BACKDROP = """#version 460 core
in vec2 vUV;
out vec4 oColor;
uniform int uMood, uBackdrop;
uniform mat4 uInvVP;
uniform vec3 uCamPos;
void main() {
    if (uBackdrop == 0) {
        vec4 farPoint = uInvVP * vec4(vUV * 2.0 - 1.0, 1.0, 1.0);
        vec3 ray = normalize(farPoint.xyz / farPoint.w - uCamPos);
        float skyHeight = smoothstep(0.0, 0.36, ray.y);
        vec3 horizon = uMood == 2 ? vec3(0.10, 0.17, 0.32) : uMood == 1 ? vec3(0.78, 0.43, 0.35) : vec3(0.64, 0.79, 0.90);
        vec3 zenith = uMood == 2 ? vec3(0.012, 0.025, 0.075) : uMood == 1 ? vec3(0.30, 0.23, 0.43) : vec3(0.17, 0.43, 0.76);
        vec3 sky = mix(horizon, zenith, skyHeight);
        float distance = -max(0.01, uCamPos.y) / min(-0.0001, ray.y);
        vec2 ground = uCamPos.xz + ray.xz * distance;
        float shore = length(ground) - 5.5 + 0.22 * sin(ground.x * 0.8);
        vec3 sand = uMood == 2 ? vec3(0.12, 0.15, 0.22) : uMood == 1 ? vec3(0.50, 0.31, 0.20) : vec3(0.68, 0.54, 0.37);
        vec3 sea = uMood == 2 ? vec3(0.028, 0.065, 0.13) : uMood == 1 ? vec3(0.22, 0.32, 0.38) : vec3(0.10, 0.47, 0.60);
        sea += 0.025 * sin(ground.y * 5.0 + sin(ground.x * 2.0)) * (1.0 - smoothstep(6.0, 18.0, distance));
        vec3 beach = mix(sand, sea, smoothstep(-0.10, 0.10, shore));
        beach += vec3(0.14) * (1.0 - smoothstep(0.0, 0.15, abs(shore)));
        oColor = vec4(mix(sky, beach, smoothstep(0.0, 0.16, -ray.y)), 1.0);
        return;
    }
    if (uBackdrop == 4) {
        float glow = exp(-dot(vUV - vec2(0.5, 0.53), vUV - vec2(0.5, 0.53)) * 4.0);
        oColor = vec4(mix(vec3(0.88, 1.01, 1.23), vec3(1.29, 1.48, 1.82), glow), 1.0);
        return;
    }
    vec2 p = vUV - vec2(0.5, 0.56);
    float rad = length(p * vec2(1.0, 0.82));
    vec3 topC  = (uMood == 0) ? vec3(0.055, 0.068, 0.105) : vec3(0.095, 0.068, 0.098);
    vec3 midC  = (uMood == 0) ? vec3(0.128, 0.145, 0.195) : vec3(0.190, 0.135, 0.155);
    vec3 botC  = (uMood == 0) ? vec3(0.042, 0.048, 0.070) : vec3(0.058, 0.044, 0.064);
    vec3 glowC = (uMood == 0) ? vec3(0.24, 0.26, 0.34)    : vec3(0.36, 0.24, 0.22);
    vec3 bg = mix(botC, topC, smoothstep(0.0, 1.0, vUV.y));
    bg = mix(bg, midC, exp(-rad * rad * 2.1));
    bg += glowC * exp(-rad * rad * 4.8) * 0.38;
    oColor = vec4(uMood == 2 ? bg * vec3(0.41, 0.59, 0.85) : bg, 1.0);
}
"""

VS_FLOOR = """#version 460 core
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj;
uniform float uFloorY;
out vec3 vWorldPos;
void main() {
    vWorldPos = aPos + vec3(0.0, uFloorY, 0.0);
    gl_Position = uViewProj * vec4(vWorldPos, 1.0);
}
"""

FS_FLOOR = """#version 460 core
in vec3 vWorldPos;
out vec4 oColor;
uniform int uMood, uBackdrop;
uniform vec3 uKeyDir;
""" + PCSS_GLSL + """
void main() {
    float sh = 1.0 - shadowVisibility(vWorldPos, vec3(0, 1, 0), uKeyDir.y);
    if (uBackdrop == 0) {
        oColor = vec4(vec3(0.12, 0.09, 0.07), sh * 0.36);
        return;
    }
    float r = length(vWorldPos.xz);
    float fade = exp(-r * r * 1.15);
    if (uBackdrop == 3 || uBackdrop == 4) {
        oColor = vec4(0.08, 0.06, 0.10, sh * fade * 0.42);
        return;
    }
    vec3 base = uMood == 1 ? vec3(0.13, 0.10, 0.12) : vec3(0.095, 0.105, 0.138);
    float ring = (1.0 - smoothstep(0.0, 0.014, abs(r - 0.52))) * 0.12;
    oColor = vec4(base * (1.0 - sh * 0.65) + vec3(ring), fade * 0.88);
}
"""

VS_MAIN = """#version 460 core
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
layout(location=2) in vec2 aUV;
layout(location=3) in vec2 aUv1;
layout(location=4) in vec2 aUv2;
layout(location=5) in float aVertexColorR;

uniform mat4 uModel, uViewProj;
uniform vec3 uHeadCenter;

out vec3 vWorldPos, vLocalPos, vWorldNorm, vSoftNorm;
out vec2 vUV, vUv1, vUv2;
out float vVCR;

void main() {
    vec4 wp = uModel * vec4(aPos, 1.0);
    vWorldPos = wp.xyz;
    vLocalPos = aPos;
    vWorldNorm = normalize(transpose(inverse(mat3(uModel))) * aNorm);
    vSoftNorm = normalize(mat3(uModel) * normalize(aPos - uHeadCenter));
    vUV = aUV;
    vUv1 = aUv1;
    vUv2 = aUv2;
    vVCR = aVertexColorR;
    gl_Position = uViewProj * wp;
}
"""

FS_MAIN = "#version 460 core\n" + COVERAGE_GLSL + """
in vec3 vWorldPos, vLocalPos, vWorldNorm, vSoftNorm;
in vec2 vUV, vUv1, vUv2;
in float vVCR;

out vec4 oColor;

uniform sampler2D uMainTex, uColorMask, uDetailMask, uTexture2;
uniform sampler2D uSSAOTex;
uniform sampler2D uBodyLine, uNipTex, uUnderhairTex, uSkinOverlay;

uniform float uUseMain, uUseColorMask, uUseDetail, uUseTex2;
uniform float uUseBodyLine, uBodyDetailPower, uNipEnabled, uAreolaSize, uNipGloss, uUseUnderhair, uPelvisCleft;
uniform int uMatType; // 0=cloth/lace, 1=skin(body), 2=face, 3=hair, 4=eye_iris, 5=unlit_detail, 6=metal/leather
uniform vec3 uBaseColor, uColor2, uColor3, uShadowColor, uSkinSubColor, uUnderhairColor;
uniform vec4 uNipColor;
uniform float uUseSkinOverlay, uOpaque;
uniform vec3 uHairStart, uHairEnd;
uniform float uHairGrad, uFaceSoftNormal, uOpacity, uCutoff, uUseSSAO;
uniform vec2 uViewportSize;
uniform vec3 uCamPos, uKeyDir, uKeyColor, uFillDir, uFillColor, uRimDir, uRimColor, uSkyColor, uGroundColor;

const float PI = 3.14159265359;
""" + PCSS_GLSL + """

float D_GGX(float NdotH, float rough) {
    float a = rough * rough, a2 = a * a;
    float d = (NdotH * NdotH) * (a2 - 1.0) + 1.0;
    return a2 / max(PI * d * d, 1e-5);
}

float G_SchlickGGX(float NdotV, float NdotL, float rough) {
    float r = rough + 1.0, k = (r * r) / 8.0;
    return (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));
}

vec3 F_Schlick(float cosTheta, vec3 F0) {
    return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 skinSSS(float NdotL, float shadow, float curvature) {
    float litN = NdotL * mix(0.46, 1.0, shadow);
    vec3 spread = vec3(0.48, 0.29, 0.20);
    vec3 wrap = clamp((vec3(litN) + spread) / (1.0 + spread), 0.0, 1.0);
    float scatterBell = exp(-pow((litN - 0.02) * 3.1, 2.0)) * curvature;
    return (wrap + vec3(0.91, 0.35, 0.24) * scatterBell * 0.25) * mix(0.60, 1.0, shadow);
}

void main() {
    clipCoverage(vUV);
    vec4 texel = (uUseMain > 0.5) ? texture(uMainTex, vUV) : vec4(1.0);
    float alpha = texel.a * uOpacity;
    if (alpha <= uCutoff) discard;
    if (uUseMain > 0.5 && (uMatType == 0 || uMatType == 1 || uMatType == 2 ||
                           uMatType == 4 || uMatType == 6))
        texel.rgb = texture(uMainTex, vUV, -0.30).rgb;

    vec3 tint = uBaseColor;
    if (uUseColorMask > 0.5) {
        vec3 mask = texture(uColorMask, vUV).rgb;
        float mSum = max(1.0, dot(mask, vec3(1.0)));
        tint = (uBaseColor * (mask.r + max(0.0, 1.0 - dot(mask, vec3(1.0)))) + uColor2 * mask.g + uColor3 * mask.b) / mSum;
    }
    if (uHairGrad > 0.5) {
        float y = clamp((0.20 - vLocalPos.y) / 0.56, 0.0, 1.0);
        vec3 topMix = mix(uHairStart, tint, smoothstep(0.0, 0.42, y));
        vec3 botMix = mix(tint, uHairEnd, smoothstep(0.42, 1.0, y));
        tint = mix(topMix, botMix, step(0.42, y));
    }

    vec3 albedo = texel.rgb * tint;
    vec3 detail = (uUseDetail > 0.5) ? texture(uDetailMask, vUV).rgb : vec3(1.0, 0.0, 0.0);
    bool isSkin = (uMatType == 1 || uMatType == 2);
    bool isFace = (uMatType == 2);
    bool isHair = (uMatType == 3);

    if (uUseSkinOverlay > 0.5) {
        vec4 overlay = texture(uSkinOverlay, vUV);
        albedo = mix(albedo, overlay.rgb, overlay.a);
    }
    if (uUseDetail > 0.5 && !isSkin && !isHair && uMatType != 4 && uMatType != 5)
        albedo = mix(albedo, albedo * 0.58, detail.r * 0.50);

    // KKS anatomical body shading (cf_body_00_line B channel: collarbone, under-bust, navel, groin)
    if (uUseBodyLine > 0.5) {
        float lineB = clamp(texture(uBodyLine, vUV).b, 0.0, 1.0);
        float bodyLine = lineB * uBodyDetailPower * (isFace ? 0.22 : 1.0);
        vec3 subRatio = clamp(uSkinSubColor / max(uBaseColor, vec3(0.12)), vec3(0.55), vec3(1.0));
        albedo = mix(albedo, albedo * subRatio, bodyLine * 0.57);
    }

    // Pelvic anatomy vertical cleft & groove shading on o_mnpb
    if (uPelvisCleft > 0.5) {
        float cx = abs(vUV.x - 0.5);
        float cleft = exp(-pow(cx * 18.0, 2.0)) * smoothstep(0.08, 0.28, vUV.y) * (1.0 - smoothstep(0.76, 0.96, vUV.y));
        float groove = exp(-pow(cx * 44.0, 2.0)) * smoothstep(0.12, 0.30, vUV.y) * (1.0 - smoothstep(0.72, 0.92, vUV.y));
        albedo = mix(albedo, uSkinSubColor * vec3(0.86, 0.66, 0.64), cleft * 0.72);
        albedo = mix(albedo, uSkinSubColor * vec3(0.54, 0.32, 0.34), groove * 0.80);
    }

    float nipSpec = 0.0;
    // Koikano/main_skin encodes the areola, gloss and coverage in UV1 and R/G/A.
    if (uNipEnabled > 0.5) {
        float edge = clamp((length(vUv1 - 0.5) - 0.06) / 0.06, 0.0, 1.0);
        vec2 scaled = 0.5 + (vUv1 - 0.5) * (2.0 - 1.4 * uAreolaSize);
        vec4 nip = texture(uNipTex, vVCR * mix(vUv1, scaled, edge));
        vec3 tone = nip.r * (uNipColor.rgb + vec3(0.33 * nip.g * uNipGloss));
        albedo = mix(albedo, tone, nip.a * uNipColor.a);
        nipSpec = nip.g * nip.a * uNipGloss * uNipColor.a;
    }

    // KKS UV2 underhair composite
    if (uUseUnderhair > 0.5 && vUv2.x > 0.005 && vUv2.x < 0.995 && vUv2.y > 0.005 && vUv2.y < 0.995) {
        vec4 uhS = texture(uUnderhairTex, vUv2);
        albedo = mix(albedo, uUnderhairColor, uhS.a * 0.82);
    }

    vec3 geomN = normalize(vWorldNorm) * (gl_FrontFacing ? 1.0 : -1.0);
    vec3 N = geomN;
    vec3 specN = (uFaceSoftNormal > 0.01) ? normalize(mix(N, normalize(vSoftNorm), uFaceSoftNormal * smoothstep(0.035, 0.105, vLocalPos.y))) : N;
    vec3 V = normalize(uCamPos - vWorldPos);
    vec3 L = normalize(uKeyDir);
    vec3 H = normalize(L + V);
    vec3 Lfill = normalize(uFillDir);
    vec3 Lrim = normalize(uRimDir);

    float NdotL = dot(N, L);
    float rawNdotL = dot(geomN, L);
    float NdotV = max(dot(N, V), 0.001);
    float NdotH = max(dot(specN, H), 0.0);
    float HdotV = max(dot(H, V), 0.0);

    vec2 screenUV = gl_FragCoord.xy / uViewportSize;
    float rawAO = (uUseSSAO > 0.5) ? texture(uSSAOTex, screenUV).r : 1.0;
    float aoStrength = isFace ? 0.10 : (isSkin ? 0.22 : (isHair ? 0.42 : 0.54));
    float ao = mix(1.0, rawAO, aoStrength);

    float castVis = shadowVisibility(vWorldPos, geomN, rawNdotL);
    float shadow = mix(1.0, castVis, isFace ? 0.23 : (isSkin ? 0.62 : 0.76));
    vec3 hemi = mix(uGroundColor, uSkyColor, N.y * 0.5 + 0.5);

    if (uMatType == 5) {
        vec3 col = albedo * mix(vec3(0.84, 0.85, 0.90), vec3(1.02), clamp(NdotL * 0.5 + 0.5, 0.0, 1.0)) * mix(1.0, rawAO, 0.18);
        oColor = vec4(col, uOpaque > 0.5 ? 1.0 : alpha);
        return;
    }

    if (uMatType == 4) {
        float corneaSpec = min(D_GGX(NdotH, 0.12) * 0.090, 0.56) * mix(0.45, 1.0, castVis);
        float corneaFill = pow(max(dot(N, normalize(Lfill + V)), 0.0), 34.0) * 0.068;
        float fillBounce = max(dot(N, Lfill), 0.0) * 0.14;
        vec3 col = albedo * (0.95 + 0.17 * max(NdotL, 0.0) + fillBounce)
            + vec3(1.0, 0.98, 0.96) * corneaSpec + uFillColor * corneaFill;
        oColor = vec4(col, uOpaque > 0.5 ? 1.0 : alpha);
        return;
    }

    vec3 color = vec3(0.0);
    if (isSkin) {
        float curv = 1.0;
        vec3 diffKey = skinSSS(NdotL, shadow, curv) * uKeyColor * 0.82;
        vec3 diffFill = skinSSS(dot(N, Lfill), 1.0, curv * 0.55) * uFillColor * 0.24;
        float oilMask = (uUseDetail > 0.5) ? detail.g : 0.25;
        vec3 F = F_Schlick(HdotV, vec3(0.032));
        float nlPos = max(NdotL, 0.0);
        float specBroad = D_GGX(NdotH, 0.50) * G_SchlickGGX(NdotV, nlPos, 0.50) / max(4.0 * NdotV * nlPos + 0.001, 0.001);
        float specTight = D_GGX(NdotH, 0.20) * G_SchlickGGX(NdotV, nlPos, 0.20) / max(4.0 * NdotV * nlPos + 0.001, 0.001);
        float nipBoost = nipSpec * 0.15;
        vec3 spec = F * (specBroad * 0.26 + specTight * (0.11 + oilMask * 0.24 + nipBoost)) * nlPos * uKeyColor * shadow;
        float rim = pow(1.0 - NdotV, 3.0) * smoothstep(-0.15, 0.75, dot(N, Lrim)) * 0.46;
        vec3 peach = mix(albedo * vec3(1.05, 0.94, 0.90), uSkinSubColor, 0.24);
        float occluded = clamp((1.0 - castVis) * 0.32 + (1.0 - ao) * 1.2
                               + (1.0 - smoothstep(-0.32, 0.22, NdotL)) * 0.26, 0.0, 0.60);
        vec3 scattered = mix(albedo, peach, occluded);
        vec3 ambSkin = scattered * hemi * vec3(0.88, 0.73, 0.72) * 0.39 * ao;
        color = ambSkin + scattered * (diffKey + diffFill) * mix(1.0, ao, 0.50) + spec + albedo * uRimColor * rim;
    } else if (isHair) {
        vec3 upRef = abs(N.y) < 0.96 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 B_strand = normalize(cross(N, normalize(cross(upRef, N))));
        float strandNoise = (uUseDetail > 0.5) ? detail.g : ((uUseTex2 > 0.5) ? texture(uTexture2, vUV).r : 0.55);
        vec3 T1 = normalize(B_strand + N * ((strandNoise - 0.5) * 0.32 - 0.12));
        vec3 T2 = normalize(B_strand + N * ((strandNoise - 0.5) * 0.26 + 0.16));
        float sinTH1 = sqrt(max(0.0, 1.0 - dot(T1, H) * dot(T1, H)));
        float sinTH2 = sqrt(max(0.0, 1.0 - dot(T2, H) * dot(T2, H)));
        float crownMask = smoothstep(-0.34, 0.02, vLocalPos.y) * (1.0 - smoothstep(0.18, 0.25, vLocalPos.y));
        float pale = smoothstep(0.38, 0.86, dot(albedo, vec3(0.2126, 0.7152, 0.0722)));
        float highlight = mix(1.0, 0.62, pale);
        float spec1 = pow(sinTH1, 72.0) * 0.76 * crownMask * highlight;
        float spec2 = pow(sinTH2, 23.0) * 0.37 * crownMask * highlight;
        float wrapDiff = clamp((NdotL + 0.28) / 1.28, 0.0, 1.0) * mix(0.35, 1.0, shadow);
        float fillDiff = clamp((dot(N, Lfill) + 0.30) / 1.30, 0.0, 1.0);
        float rim = pow(1.0 - NdotV, 2.5) * smoothstep(-0.25, 0.83, dot(N, Lrim)) * mix(0.59, 0.38, pale);
        vec3 ambHair = albedo * hemi * 0.42 * ao;
        vec3 diffHair = albedo * (uKeyColor * wrapDiff * 0.92 + uFillColor * fillDiff * 0.34);
        vec3 specHair = (uKeyColor * spec1 + mix(uKeyColor, albedo * 1.6, 0.60) * spec2) * mix(0.25, 1.0, shadow) * mix(0.55, 1.0, strandNoise);
        color = ambHair + diffHair * mix(1.0, ao, 0.45) + specHair + mix(albedo, uRimColor, 0.55) * rim;
    } else {
        bool isGlossy = (uMatType == 6);
        float rough = isGlossy ? 0.26 : 0.62;
        vec3 F0 = isGlossy ? vec3(0.06) : vec3(0.032);
        float foldAO = (uUseDetail > 0.5) ? (1.0 - detail.g * 0.30) : 1.0;
        float nlPos = max(NdotL, 0.0);
        float nlWrap = clamp((NdotL + 0.18) / 1.18, 0.0, 1.0) * mix(0.32, 1.0, shadow);
        float fillDiff = clamp((dot(N, Lfill) + 0.20) / 1.20, 0.0, 1.0);
        vec3 spec = (D_GGX(NdotH, rough) * G_SchlickGGX(NdotV, nlPos, rough) * F_Schlick(HdotV, F0)) / max(4.0 * NdotV * nlPos + 0.001, 0.001) * nlPos * uKeyColor * shadow;
        float sheen = isGlossy ? 0.0 : pow(1.0 - NdotV, 3.4) * 0.16 * (0.4 + 0.6 * nlWrap);
        float rim = pow(1.0 - NdotV, 3.4) * smoothstep(-0.1, 0.85, dot(N, Lrim)) * 0.26;
        vec3 ambCloth = albedo * hemi * 0.46 * ao * foldAO;
        vec3 diffCloth = albedo * (uKeyColor * nlWrap * 0.96 + uFillColor * fillDiff * 0.34) * mix(1.0, ao, 0.40) * foldAO;
        color = ambCloth + diffCloth + spec * (isGlossy ? 1.25 : 0.45) + (albedo * 0.5 + vec3(0.5)) * sheen * uSkyColor + uRimColor * albedo * rim;
    }

    oColor = vec4(color, uOpaque > 0.5 ? 1.0 : alpha);
}
"""

FS_BLOOM_EXTRACT = """#version 460 core
in vec2 vUV;
out vec4 oColor;
uniform sampler2D uHDRTex;
uniform float uThreshold;
void main() {
    vec3 c = texture(uHDRTex, vUV).rgb;
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    oColor = vec4(c * smoothstep(uThreshold - 0.15, uThreshold + 0.35, lum), 1.0);
}
"""

FS_BLUR_1D = """#version 460 core
in vec2 vUV;
out vec4 oColor;
uniform sampler2D uTex;
uniform vec2 uDir;
const float W[5] = float[5](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
void main() {
    vec3 res = texture(uTex, vUV).rgb * W[0];
    for (int i = 1; i < 5; ++i) {
        vec2 off = uDir * float(i) * 1.65;
        res += (texture(uTex, vUV + off).rgb + texture(uTex, vUV - off).rgb) * W[i];
    }
    oColor = vec4(res, 1.0);
}
"""

FS_COMPOSITE = """#version 460 core
in vec2 vUV;
out vec4 oColor;
uniform sampler2D uHDRTex, uBloomTex;
uniform float uExposure, uBloomStrength;
vec3 acesFilmic(vec3 x) {
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
void main() {
    vec4 source = texture(uHDRTex, vUV);
    vec3 hdr = (source.rgb / max(source.a, 0.0001) + texture(uBloomTex, vUV).rgb * uBloomStrength) * uExposure;
    vec3 mapped = acesFilmic(hdr);
    vec2 centered = vUV * 2.0 - 1.0;
    float vig = 1.0 - dot(centered * vec2(0.52, 0.42), centered * vec2(0.52, 0.42)) * 0.24;
    mapped *= clamp(vig, 0.76, 1.0);
    oColor = vec4(pow(max(mapped, vec3(0.0)), vec3(1.0 / 2.2)), source.a);
}
"""


# ============================================================================
# 5. Native Multi-Pass OpenGL 4.6 Renderer
# ============================================================================

class DrawItem:
    def __init__(self, name, vao, idx_count, model_mat, mat_type, group,
                 main_tex=0, mask_tex=0, detail_tex=0, tex2=0,
                 body_line_tex=0, nip_tex=0, underhair_tex=0, skin_overlay=0,
                 base_color=(1, 1, 1), color2=(1, 1, 1), color3=(1, 1, 1),
                 shadow_color=(0.75, 0.72, 0.80), skin_sub_color=(0.82, 0.45, 0.35),
                 nip_color=(0.95, 0.62, 0.58, 1.0), underhair_color=(0.3, 0.25, 0.22),
                 body_detail_power=0.85, areola_size=1.0, nip_gloss=0.5, pelvis_cleft=0.0,
                 hair_start=(1, 1, 1), hair_end=(1, 1, 1), hair_grad=0.0,
                 face_soft=0.0, head_center=(0.0, 0.072, -0.025),
                 opacity=1.0, cutoff=0.05, transparent=False, depth_write=True,
                 poly_offset=0.0, render_order=0, cast_shadow=True, coverage=0):
        self.name, self.vao, self.idx_count, self.coverage = name, vao, idx_count, coverage
        self.model_mat, self.mat_type, self.group = model_mat, mat_type, group
        self.main_tex, self.mask_tex, self.detail_tex, self.tex2 = main_tex, mask_tex, detail_tex, tex2
        self.body_line_tex, self.nip_tex, self.underhair_tex = body_line_tex, nip_tex, underhair_tex
        self.base_color, self.color2, self.color3 = base_color, color2, color3
        self.shadow_color, self.skin_sub_color = shadow_color, skin_sub_color
        self.nip_color, self.underhair_color = nip_color, underhair_color
        self.body_detail_power, self.areola_size, self.nip_gloss = body_detail_power, areola_size, nip_gloss
        self.pelvis_cleft, self.skin_overlay = pelvis_cleft, skin_overlay
        self.hair_start, self.hair_end, self.hair_grad = hair_start, hair_end, hair_grad
        self.face_soft, self.head_center = face_soft, head_center
        self.opacity, self.cutoff = opacity, cutoff
        self.transparent, self.depth_write = transparent, depth_write
        self.poly_offset, self.render_order, self.cast_shadow = poly_offset, render_order, cast_shadow


class NativeGLRenderer:
    def __init__(self, gl: GL):
        self.gl = gl
        self.width = self.height = self.shadow_size = 0
        self.msaa_samples = min(4, gl.integer(0x8D57), gl.integer(0x910E))
        self.shadow_max = gl.integer(0x0D33)
        self.shadow_fbo = gl.gen_one(gl.glGenFramebuffers)
        self.shadow_tex = gl.gen_one(gl.glGenTextures)
        comparison = gl.gen_one(gl.glGenSamplers)
        for param, value in ((GL_TEXTURE_MAG_FILTER, GL_LINEAR), (GL_TEXTURE_MIN_FILTER, GL_LINEAR),
                             (GL_TEXTURE_WRAP_S, GL_CLAMP_TO_BORDER), (GL_TEXTURE_WRAP_T, GL_CLAMP_TO_BORDER),
                             (0x884C, 0x884E), (0x884D, GL_LEQUAL)):
            gl.glSamplerParameteri(comparison, param, value)
        gl.glSamplerParameterfv(comparison, GL_TEXTURE_BORDER_COLOR, (ctypes.c_float * 4)(1, 1, 1, 1))
        gl.glBindSampler(11, comparison)
        self.tex_cache, self.items = OrderedDict(), []
        self.mesh_objects, self.casters = [], []
        self.scene_textures, self.scene_id, self.shadow_key = set(), None, None
        self._uniform = lru_cache(maxsize=200)(self._uniform)

        self.prog_shadow = gl.compile_program(VS_SHADOW, FS_SHADOW, "shadow")
        self.prog_gbuf = gl.compile_program(VS_GBUFFER, FS_GBUFFER, "gbuf")
        self.prog_ssao = gl.compile_program(VS_FULLSCREEN, FS_SSAO, "ssao")
        self.prog_ssao_blur = gl.compile_program(VS_FULLSCREEN, FS_SSAO_BLUR, "ssao_blur")
        self.prog_backdrop = gl.compile_program(VS_FULLSCREEN, FS_BACKDROP, "backdrop")
        self.prog_floor = gl.compile_program(VS_FLOOR, FS_FLOOR, "floor")
        self.prog_main = gl.compile_program(VS_MAIN, FS_MAIN, "main")
        self.prog_bloom_ext = gl.compile_program(VS_FULLSCREEN, FS_BLOOM_EXTRACT, "bloom_ext")
        self.prog_blur1d = gl.compile_program(VS_FULLSCREEN, FS_BLUR_1D, "blur1d")
        self.prog_comp = gl.compile_program(VS_FULLSCREEN, FS_COMPOSITE, "comp")

        self.empty_vao = gl.gen_one(gl.glGenVertexArrays)
        self._init_floor_mesh()
        self._init_ssao_kernel()

    def _init_floor_mesh(self):
        gl = self.gl
        s = 2.6
        verts = np.array([-s, 0.0, -s, s, 0.0, -s, s, 0.0, s, -s, 0.0, s], dtype=np.float32)
        idx = np.array([0, 2, 1, 0, 3, 2], dtype=np.uint32)
        self.floor_vao = gl.gen_one(gl.glGenVertexArrays)
        vbo, ebo = gl.gen_one(gl.glGenBuffers), gl.gen_one(gl.glGenBuffers)
        gl.glBindVertexArray(self.floor_vao)
        gl.glBindBuffer(GL_ARRAY_BUFFER, vbo)
        gl.glBufferData(GL_ARRAY_BUFFER, verts.nbytes, verts.ctypes.data, GL_STATIC_DRAW)
        gl.glEnableVertexAttribArray(0)
        gl.glVertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, 12, ctypes.c_void_p(0))
        gl.glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo)
        gl.glBufferData(GL_ELEMENT_ARRAY_BUFFER, idx.nbytes, idx.ctypes.data, GL_STATIC_DRAW)
        gl.glBindVertexArray(0)

    def _init_ssao_kernel(self):
        rng = np.random.default_rng(42)
        samples = []
        for i in range(32):
            v = np.array([rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(0.08, 1.0)], dtype=np.float32)
            v /= np.linalg.norm(v)
            s = 0.1 + 0.9 * ((i / 32.0) ** 2)
            samples.append(v * s)
        self.ssao_kernel = np.ascontiguousarray(np.array(samples, dtype=np.float32))
        noise = np.zeros((4, 4, 3), dtype=np.float32)
        for y in range(4):
            for x in range(4):
                ang = rng.uniform(0.0, 2.0 * math.pi)
                noise[y, x] = [math.cos(ang) * 0.5 + 0.5, math.sin(ang) * 0.5 + 0.5, 0.5]
        self.noise_tex = self.gl.gen_one(self.gl.glGenTextures)
        self.gl.glBindTexture(GL_TEXTURE_2D, self.noise_tex)
        self.gl.glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB16F, 4, 4, 0, GL_RGB, GL_FLOAT, noise.ctypes.data)
        self.gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST)
        self.gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST)
        self.gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_REPEAT)
        self.gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_REPEAT)

    def _make_tex2d(self, internal_fmt, w, h, fmt, dtype, filt=GL_LINEAR, wrap=GL_CLAMP_TO_EDGE):
        gl = self.gl
        tex = gl.gen_one(gl.glGenTextures)
        gl.glBindTexture(GL_TEXTURE_2D, tex)
        gl.glTexImage2D(GL_TEXTURE_2D, 0, internal_fmt, w, h, 0, fmt, dtype, None)
        gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, filt)
        gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, filt)
        gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, wrap)
        gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, wrap)
        return tex

    def _check_fbo(self, name):
        st = self.gl.glCheckFramebufferStatus(GL_FRAMEBUFFER)
        if st != GL_FRAMEBUFFER_COMPLETE:
            raise RuntimeError(f"Framebuffer incomplete ({name}): 0x{st:x}")

    def set_shadow_size(self, quality):
        size = 4096 if quality == "4k" and self.shadow_max >= 4096 else 2048
        if self.shadow_max < size:
            raise RuntimeError("显卡不支持 2048×2048 阴影纹理")
        if size != self.shadow_size:
            gl = self.gl
            gl.glActiveTexture(GL_TEXTURE0)
            gl.glBindTexture(GL_TEXTURE_2D, self.shadow_tex)
            gl.glTexImage2D(GL_TEXTURE_2D, 0, GL_DEPTH_COMPONENT32F, size, size, 0, GL_DEPTH_COMPONENT, GL_FLOAT, None)
            for parameter in (GL_TEXTURE_MIN_FILTER, GL_TEXTURE_MAG_FILTER):
                gl.glTexParameteri(GL_TEXTURE_2D, parameter, GL_NEAREST)
            for parameter in (GL_TEXTURE_WRAP_S, GL_TEXTURE_WRAP_T):
                gl.glTexParameteri(GL_TEXTURE_2D, parameter, GL_CLAMP_TO_BORDER)
            gl.glTexParameterfv(GL_TEXTURE_2D, GL_TEXTURE_BORDER_COLOR, (ctypes.c_float * 4)(1, 1, 1, 1))
            gl.glBindFramebuffer(GL_FRAMEBUFFER, self.shadow_fbo)
            gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, self.shadow_tex, 0)
            gl.glDrawBuffer(GL_NONE)
            gl.glReadBuffer(GL_NONE)
            self._check_fbo("shadow")
            gl.glBindFramebuffer(GL_FRAMEBUFFER, 0)
            self.shadow_size = size
            self.shadow_key = None

    def resize(self, w, h):
        if (w, h) == (self.width, self.height):
            return
        gl = self.gl
        if self.width:
            gl.delete("Framebuffers", [self.gbuf_fbo, self.ssao_fbo, self.ssao_blur_fbo,
                                       self.msaa_fbo, self.hdr_fbo, self.out_fbo, *self.bloom_fbo])
            gl.delete("Textures", [self.gbuf_norm, self.gbuf_depth, self.ssao_tex, self.ssao_blur_tex,
                                   self.msaa_col, self.hdr_tex, self.out_tex, *self.bloom_tex])
            gl.delete("Renderbuffers", [self.msaa_depth])
        gl.glActiveTexture(GL_TEXTURE0)
        self.gbuf_fbo = gl.gen_one(gl.glGenFramebuffers)
        self.gbuf_norm = self._make_tex2d(GL_RGBA16F, w, h, GL_RGBA, GL_FLOAT, GL_NEAREST)
        self.gbuf_depth = self._make_tex2d(GL_DEPTH_COMPONENT32F, w, h, GL_DEPTH_COMPONENT, GL_FLOAT, GL_NEAREST)
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.gbuf_fbo)
        gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, self.gbuf_norm, 0)
        gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, self.gbuf_depth, 0)
        self._check_fbo("gbuf")

        self.ssao_fbo = gl.gen_one(gl.glGenFramebuffers)
        self.ssao_tex = self._make_tex2d(GL_R16F, w, h, GL_RED, GL_FLOAT, GL_LINEAR)
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.ssao_fbo)
        gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, self.ssao_tex, 0)
        self._check_fbo("ssao")

        self.ssao_blur_fbo = gl.gen_one(gl.glGenFramebuffers)
        self.ssao_blur_tex = self._make_tex2d(GL_R16F, w, h, GL_RED, GL_FLOAT, GL_LINEAR)
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.ssao_blur_fbo)
        gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, self.ssao_blur_tex, 0)
        self._check_fbo("ssao_blur")

        self.msaa_fbo = gl.gen_one(gl.glGenFramebuffers)
        self.msaa_col = gl.gen_one(gl.glGenTextures)
        gl.glBindTexture(GL_TEXTURE_2D_MULTISAMPLE, self.msaa_col)
        gl.glTexImage2DMultisample(GL_TEXTURE_2D_MULTISAMPLE, self.msaa_samples, GL_RGBA16F, w, h, GL_TRUE)
        self.msaa_depth = gl.gen_one(gl.glGenRenderbuffers)
        gl.glBindRenderbuffer(GL_RENDERBUFFER, self.msaa_depth)
        gl.glRenderbufferStorageMultisample(GL_RENDERBUFFER, self.msaa_samples, GL_DEPTH24_STENCIL8, w, h)
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.msaa_fbo)
        gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D_MULTISAMPLE, self.msaa_col, 0)
        gl.glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_STENCIL_ATTACHMENT, GL_RENDERBUFFER, self.msaa_depth)
        self._check_fbo("msaa_hdr")

        self.hdr_fbo = gl.gen_one(gl.glGenFramebuffers)
        self.hdr_tex = self._make_tex2d(GL_RGBA16F, w, h, GL_RGBA, GL_FLOAT, GL_LINEAR)
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.hdr_fbo)
        gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, self.hdr_tex, 0)
        self._check_fbo("hdr")

        self.bw, self.bh = max(1, w // 2), max(1, h // 2)
        self.bloom_fbo, self.bloom_tex = [], []
        for i in range(2):
            fbo = gl.gen_one(gl.glGenFramebuffers)
            tex = self._make_tex2d(GL_RGBA16F, self.bw, self.bh, GL_RGBA, GL_FLOAT, GL_LINEAR)
            gl.glBindFramebuffer(GL_FRAMEBUFFER, fbo)
            gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0)
            self._check_fbo(f"bloom_{i}")
            self.bloom_fbo.append(fbo)
            self.bloom_tex.append(tex)

        self.out_fbo = gl.gen_one(gl.glGenFramebuffers)
        self.out_tex = self._make_tex2d(GL_RGBA8, w, h, GL_RGBA, GL_UNSIGNED_BYTE, GL_LINEAR)
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.out_fbo)
        gl.glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, self.out_tex, 0)
        self._check_fbo("out")
        gl.glBindFramebuffer(GL_FRAMEBUFFER, 0)

        self.width, self.height = w, h

    def release_meshes(self, objects):
        self.gl.delete("VertexArrays", [vao for vao, _, _ in objects])
        self.gl.delete("Buffers", [buffer for _, vbo, ebo in objects for buffer in (vbo, ebo)])

    def prune_textures(self, keep):
        remaining = sum(size for _, size in self.tex_cache.values())
        for key, (texture, size) in list(self.tex_cache.items()):
            if remaining <= 256 * 1024**2:
                break
            if texture not in keep:
                self.gl.delete("Textures", [texture])
                del self.tex_cache[key]
                remaining -= size

    def asset_texture(self, loader, hash_id, srgb=True, clamp=False):
        return self.texture(("asset", hash_id), lambda: loader.load_pil(hash_id),
                            srgb=srgb, clamp=clamp) if hash_id else 0

    def texture(self, cache_key, make_image, srgb=True, clamp=False):
        key = (cache_key, srgb, clamp)
        if key in self.tex_cache:
            texture, _ = self.tex_cache[key]
            self.tex_cache.move_to_end(key)
            self.scene_textures.add(texture)
            return texture
        img = make_image()
        if img is None:
            return 0
        gl = self.gl
        flipped = img.convert("RGBA").transpose(Image.FLIP_TOP_BOTTOM)
        raw = flipped.tobytes()
        tex = gl.gen_one(gl.glGenTextures)
        gl.glBindTexture(GL_TEXTURE_2D, tex)
        gl.glPixelStorei(GL_UNPACK_ALIGNMENT, 1)
        gl.glTexImage2D(GL_TEXTURE_2D, 0, GL_SRGB8_ALPHA8 if srgb else GL_RGBA8, flipped.width, flipped.height, 0, GL_RGBA, GL_UNSIGNED_BYTE, raw)
        gl.glGenerateMipmap(GL_TEXTURE_2D)
        gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR_MIPMAP_LINEAR)
        gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
        wrap = GL_CLAMP_TO_EDGE if clamp else GL_REPEAT
        gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, wrap)
        gl.glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, wrap)
        gl.glTexParameterfv(GL_TEXTURE_2D, GL_TEXTURE_MAX_ANISOTROPY_EXT, (ctypes.c_float * 1)(8.0))
        self.tex_cache[key] = (tex, flipped.width * flipped.height * 4 * 4 // 3)
        self.scene_textures.add(tex)
        return tex

    def upload_mesh(self, pos, norm, uv, tri, uv1=None, uv2=None, vc=None):
        gl = self.gl
        n = len(pos)
        u1 = uv1 if uv1 is not None else np.zeros((n, 2), dtype=np.float32)
        u2 = uv2 if uv2 is not None else np.zeros((n, 2), dtype=np.float32)
        red = vc.reshape(n, 1) / 255.0 if vc is not None else np.ones((n, 1), dtype=np.float32)
        inter = np.ascontiguousarray(np.hstack([pos, norm, uv, u1, u2, red]).astype(np.float32))
        tri_u32 = np.ascontiguousarray(tri.astype(np.uint32))
        vao = gl.gen_one(gl.glGenVertexArrays)
        vbo, ebo = gl.gen_one(gl.glGenBuffers), gl.gen_one(gl.glGenBuffers)
        gl.glBindVertexArray(vao)
        gl.glBindBuffer(GL_ARRAY_BUFFER, vbo)
        gl.glBufferData(GL_ARRAY_BUFFER, inter.nbytes, inter.ctypes.data, GL_STATIC_DRAW)
        stride = 13 * 4
        for loc, cnt, off in [(0, 3, 0), (1, 3, 12), (2, 2, 24), (3, 2, 32), (4, 2, 40), (5, 1, 48)]:
            gl.glEnableVertexAttribArray(loc)
            gl.glVertexAttribPointer(loc, cnt, GL_FLOAT, GL_FALSE, stride, ctypes.c_void_p(off))
        gl.glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo)
        gl.glBufferData(GL_ELEMENT_ARRAY_BUFFER, tri_u32.nbytes, tri_u32.ctypes.data, GL_STATIC_DRAW)
        gl.glBindVertexArray(0)
        self.mesh_objects.append((vao, vbo, ebo))
        return vao, len(tri_u32)

    def _uniform(self, p, n):
        return self.gl.glGetUniformLocation(p, n.encode("ascii"))

    def _m4(self, p, n, m):
        loc = self._uniform(p, n)
        if loc >= 0:
            buf = gl_mat(m)
            self.gl.glUniformMatrix4fv(loc, 1, GL_FALSE, buf.ctypes.data_as(ctypes.POINTER(ctypes.c_float)))

    def _1i(self, p, n, v):
        loc = self._uniform(p, n)
        if loc >= 0:
            self.gl.glUniform1i(loc, int(v))

    def _1f(self, p, n, v):
        loc = self._uniform(p, n)
        if loc >= 0:
            self.gl.glUniform1f(loc, float(v))

    def _2f(self, p, n, x, y):
        loc = self._uniform(p, n)
        if loc >= 0:
            self.gl.glUniform2f(loc, float(x), float(y))

    def _3f(self, p, n, v):
        loc = self._uniform(p, n)
        if loc >= 0:
            self.gl.glUniform3f(loc, float(v[0]), float(v[1]), float(v[2]))

    def _4f(self, p, n, v):
        loc = self._uniform(p, n)
        if loc >= 0:
            self.gl.glUniform4f(loc, *map(float, v))

    def _tex(self, u, t):
        self.gl.glActiveTexture(GL_TEXTURE0 + u)
        self.gl.glBindTexture(GL_TEXTURE_2D, t)

    def light_projection(self, key_dir, floor_y):
        if not self.casters:
            points = np.array([[-0.2, 0.0, -0.2], [0.2, 1.8, 0.2]], dtype=np.float32)
        else:
            points = np.concatenate(self.casters)
        ground = points - (points[:, 1:2] - floor_y) * key_dir / key_dir[1]
        # A fixed light-space orientation lets the snapped center stay stable as the actor moves.
        up = (0, 0, 1) if abs(key_dir[1]) > 0.97 else (0, 1, 0)
        rotation = mat4_look_at(key_dir, (0, 0, 0), up)[:3, :3]
        fitted = np.concatenate((points, ground)) @ rotation.T
        lo, hi = fitted.min(axis=0), fitted.max(axis=0)
        extent = np.ceil((hi[:2] - lo[:2] + 0.12) * 128) / 128
        texel = extent / self.shadow_size
        center = np.round((lo[:2] + hi[:2]) * 0.5 / texel) * texel
        light_view = mat4_identity()
        light_view[:3, :3] = rotation
        light_view[:2, 3] = -center
        light_view[2, 3] = -hi[2] - 0.12
        half_w, half_h = extent * 0.5
        near, far = 0.04, float(hi[2] - lo[2] + 0.24)
        proj = mat4_ortho(-half_w, half_w, -half_h, half_h, near, far)
        return proj @ light_view, (*texel, far - near)

    def _coverage(self, program, item):
        self._tex(10, item.coverage)
        self._1f(program, "uUseCoverage", bool(item.coverage))

    def _shadow_uniforms(self, program, light_vp, scale, softness, key_dir):
        self._m4(program, "uLightVP", light_vp)
        self._3f(program, "uShadowScale", scale)
        self._1f(program, "uShadowSoftness", softness)
        self._3f(program, "uKeyDir", key_dir)
        self._tex(11, self.shadow_tex)
        self._1i(program, "uShadowCompare", 11)

    def render_frame(self, cam_pos, cam_target, fov_deg, near, far, light, mood, backdrop, softness, use_ssao, floor_y):
        gl, w, h = self.gl, self.width, self.height
        view = mat4_look_at(cam_pos, cam_target)
        proj = mat4_perspective(fov_deg, w / float(h), near, far)
        vp = proj @ view

        lx, ly = light
        key_dir = normalize([lx, max(0.08, (ly + 1.0) * 0.47), 0.68 - 0.35 * abs(lx)])
        key_col = ((1.16, 1.12, 1.07), (1.26, 1.04, 0.88), (0.72, 0.87, 1.16))[mood]
        fill_dir = normalize([-0.72, 0.28, 0.56])
        fill_col = ((0.58, 0.72, 0.92), (0.62, 0.58, 0.82), (0.40, 0.49, 0.78))[mood]
        rim_dir = normalize([-0.40, 0.50, -0.84])
        rim_col = ((1.06, 1.14, 1.28), (1.28, 0.92, 0.78), (0.66, 0.82, 1.28))[mood]
        sky_col = ((0.68, 0.78, 0.96), (0.78, 0.66, 0.76), (0.35, 0.45, 0.74))[mood]
        ground_col = ((0.48, 0.42, 0.44), (0.45, 0.34, 0.36), (0.25, 0.29, 0.44))[mood]
        opaque = [it for it in self.items if not it.transparent]
        transp = sorted((it for it in self.items if it.transparent), key=lambda x: x.render_order)
        shadow_key = (self.scene_id, light, self.shadow_size, floor_y)

        if shadow_key != self.shadow_key:
            light_vp, scale = self.light_projection(key_dir, floor_y)
            # Pass 1: Shadow Map
            gl.glBindFramebuffer(GL_FRAMEBUFFER, self.shadow_fbo)
            gl.glViewport(0, 0, self.shadow_size, self.shadow_size)
            gl.glEnable(GL_DEPTH_TEST)
            gl.glDepthFunc(GL_LESS)
            gl.glDepthMask(GL_TRUE)
            gl.glDisable(GL_BLEND)
            gl.glDisable(GL_CULL_FACE)
            gl.glEnable(GL_POLYGON_OFFSET_FILL)
            gl.glPolygonOffset(0.55, 1.0)
            gl.glClear(GL_DEPTH_BUFFER_BIT)
            gl.glUseProgram(self.prog_shadow)
            self._m4(self.prog_shadow, "uLightVP", light_vp)
            self._1i(self.prog_shadow, "uMainTex", 0)
            self._1i(self.prog_shadow, "uCoverage", 10)
            for it in opaque:
                if not it.cast_shadow:
                    continue
                self._m4(self.prog_shadow, "uModel", it.model_mat)
                self._tex(0, it.main_tex)
                self._coverage(self.prog_shadow, it)
                self._1f(self.prog_shadow, "uUseMain", 1.0 if it.main_tex else 0.0)
                self._1f(self.prog_shadow, "uCutoff", it.cutoff)
                gl.glBindVertexArray(it.vao)
                gl.glDrawElements(GL_TRIANGLES, it.idx_count, GL_UNSIGNED_INT, ctypes.c_void_p(0))
            gl.glDisable(GL_POLYGON_OFFSET_FILL)

            self.shadow_key, self.shadow_projection = shadow_key, (light_vp, scale)
        light_vp, scale = self.shadow_projection

        if use_ssao:
            # Pass 2: G-Buffer
            gl.glBindFramebuffer(GL_FRAMEBUFFER, self.gbuf_fbo)
            gl.glViewport(0, 0, w, h)
            gl.glClearColor(0.5, 0.5, 1.0, 1.0)
            gl.glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT)
            gl.glUseProgram(self.prog_gbuf)
            self._m4(self.prog_gbuf, "uView", view)
            self._m4(self.prog_gbuf, "uProj", proj)
            gl.glEnable(GL_DEPTH_TEST)
            gl.glDepthFunc(GL_LESS)
            gl.glDepthMask(GL_TRUE)
            self._1i(self.prog_gbuf, "uMainTex", 0)
            self._1i(self.prog_gbuf, "uCoverage", 10)
            for it in opaque:
                self._m4(self.prog_gbuf, "uModel", it.model_mat)
                self._tex(0, it.main_tex)
                self._coverage(self.prog_gbuf, it)
                self._1f(self.prog_gbuf, "uUseMain", 1.0 if it.main_tex else 0.0)
                self._1f(self.prog_gbuf, "uCutoff", it.cutoff)
                gl.glBindVertexArray(it.vao)
                gl.glDrawElements(GL_TRIANGLES, it.idx_count, GL_UNSIGNED_INT, ctypes.c_void_p(0))

        # Pass 3: SSAO + Bilateral Blur
            gl.glDisable(GL_DEPTH_TEST)
            gl.glBindFramebuffer(GL_FRAMEBUFFER, self.ssao_fbo)
            gl.glUseProgram(self.prog_ssao)
            self._tex(0, self.gbuf_depth)
            self._tex(1, self.gbuf_norm)
            self._tex(2, self.noise_tex)
            self._1i(self.prog_ssao, "uDepthTex", 0)
            self._1i(self.prog_ssao, "uNormalTex", 1)
            self._1i(self.prog_ssao, "uNoiseTex", 2)
            gl.glUniform3fv(gl.glGetUniformLocation(self.prog_ssao, b"uSamples"), 32, self.ssao_kernel.ctypes.data_as(ctypes.POINTER(ctypes.c_float)))
            self._m4(self.prog_ssao, "uProj", proj)
            self._m4(self.prog_ssao, "uInvProj", np.linalg.inv(proj).astype(np.float32))
            self._2f(self.prog_ssao, "uNoiseScale", w / 4.0, h / 4.0)
            self._1f(self.prog_ssao, "uRadius", 0.068)
            self._1f(self.prog_ssao, "uBias", 0.0026)
            gl.glBindVertexArray(self.empty_vao)
            gl.glDrawArrays(GL_TRIANGLES, 0, 3)

            gl.glBindFramebuffer(GL_FRAMEBUFFER, self.ssao_blur_fbo)
            gl.glUseProgram(self.prog_ssao_blur)
            self._tex(0, self.ssao_tex)
            self._tex(1, self.gbuf_depth)
            self._1i(self.prog_ssao_blur, "uSSAOTex", 0)
            self._1i(self.prog_ssao_blur, "uDepthTex", 1)
            self._2f(self.prog_ssao_blur, "uTexelSize", 1.0 / w, 1.0 / h)
            gl.glDrawArrays(GL_TRIANGLES, 0, 3)

        # Pass 4: HDR shading into multisampled color and depth.
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.msaa_fbo)
        gl.glViewport(0, 0, w, h)
        gl.glEnable(GL_MULTISAMPLE)
        gl.glDepthMask(GL_TRUE)
        gl.glClearColor(0.0, 0.0, 0.0, 0.0)
        gl.glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT)
        gl.glDisable(GL_BLEND)
        gl.glDisable(GL_DEPTH_TEST)
        gl.glDepthMask(GL_FALSE)
        if backdrop not in (2, 3):
            gl.glUseProgram(self.prog_backdrop)
            self._1i(self.prog_backdrop, "uMood", mood)
            self._1i(self.prog_backdrop, "uBackdrop", backdrop)
            self._m4(self.prog_backdrop, "uInvVP", np.linalg.inv(vp).astype(np.float32))
            self._3f(self.prog_backdrop, "uCamPos", cam_pos)
            gl.glBindVertexArray(self.empty_vao)
            gl.glDrawArrays(GL_TRIANGLES, 0, 3)

        if backdrop != 2:
            gl.glEnable(GL_BLEND)
            gl.glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_TRUE, GL_ONE_MINUS_SRC_ALPHA)
            gl.glUseProgram(self.prog_floor)
            self._1f(self.prog_floor, "uFloorY", floor_y)
            self._m4(self.prog_floor, "uViewProj", vp)
            self._shadow_uniforms(self.prog_floor, light_vp, scale, softness, key_dir)
            self._tex(0, self.shadow_tex)
            self._1i(self.prog_floor, "uShadowMap", 0)
            self._1i(self.prog_floor, "uMood", mood)
            self._1i(self.prog_floor, "uBackdrop", backdrop)
            gl.glBindVertexArray(self.floor_vao)
            gl.glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_INT, ctypes.c_void_p(0))

        gl.glEnable(GL_DEPTH_TEST)
        gl.glDepthFunc(GL_LEQUAL)
        pm = self.prog_main
        gl.glUseProgram(pm)
        self._m4(pm, "uViewProj", vp)
        self._shadow_uniforms(pm, light_vp, scale, softness, key_dir)
        self._2f(pm, "uViewportSize", w, h)
        self._3f(pm, "uCamPos", cam_pos)
        self._3f(pm, "uKeyDir", key_dir)
        self._3f(pm, "uKeyColor", key_col)
        self._3f(pm, "uFillDir", fill_dir)
        self._3f(pm, "uFillColor", fill_col)
        self._3f(pm, "uRimDir", rim_dir)
        self._3f(pm, "uRimColor", rim_col)
        self._3f(pm, "uSkyColor", sky_col)
        self._3f(pm, "uGroundColor", ground_col)
        self._1f(pm, "uUseSSAO", 1.0 if use_ssao else 0.0)
        self._tex(4, self.shadow_tex)
        self._tex(5, self.ssao_blur_tex)
        for nm, unit in [("uMainTex", 0), ("uColorMask", 1), ("uDetailMask", 2), ("uTexture2", 3),
                         ("uShadowMap", 4), ("uSSAOTex", 5), ("uBodyLine", 6), ("uNipTex", 7), ("uUnderhairTex", 8), ("uSkinOverlay", 9), ("uCoverage", 10)]:
            self._1i(pm, nm, unit)

        def draw_list(lst, blend):
            if blend:
                gl.glEnable(GL_BLEND)
                gl.glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_TRUE, GL_ONE_MINUS_SRC_ALPHA)
            else:
                gl.glDisable(GL_BLEND)
            self._1f(pm, "uOpaque", not blend)
            for it in lst:
                self._coverage(pm, it)
                gl.glDepthMask(GL_TRUE if it.depth_write else GL_FALSE)
                if abs(it.poly_offset) > 1e-4:
                    gl.glEnable(GL_POLYGON_OFFSET_FILL)
                    gl.glPolygonOffset(it.poly_offset, it.poly_offset)
                else:
                    gl.glDisable(GL_POLYGON_OFFSET_FILL)
                self._m4(pm, "uModel", it.model_mat)
                self._tex(0, it.main_tex)
                self._tex(1, it.mask_tex)
                self._tex(2, it.detail_tex)
                self._tex(3, it.tex2)
                self._tex(6, it.body_line_tex)
                self._tex(7, it.nip_tex)
                self._tex(8, it.underhair_tex)
                self._tex(9, it.skin_overlay)
                self._1f(pm, "uUseSkinOverlay", float(bool(it.skin_overlay)))
                self._1f(pm, "uUseMain", 1.0 if it.main_tex else 0.0)
                self._1f(pm, "uUseColorMask", 1.0 if it.mask_tex else 0.0)
                self._1f(pm, "uUseDetail", 1.0 if it.detail_tex else 0.0)
                self._1f(pm, "uUseTex2", 1.0 if it.tex2 else 0.0)
                self._1f(pm, "uUseBodyLine", 1.0 if it.body_line_tex else 0.0)
                self._1f(pm, "uBodyDetailPower", it.body_detail_power)
                self._1f(pm, "uNipEnabled", 1.0 if it.nip_tex else 0.0)
                self._1f(pm, "uAreolaSize", it.areola_size)
                self._1f(pm, "uNipGloss", it.nip_gloss)
                self._1f(pm, "uUseUnderhair", 1.0 if it.underhair_tex else 0.0)
                self._1f(pm, "uPelvisCleft", it.pelvis_cleft)
                self._1i(pm, "uMatType", it.mat_type)
                self._3f(pm, "uBaseColor", it.base_color)
                self._3f(pm, "uColor2", it.color2)
                self._3f(pm, "uColor3", it.color3)
                self._3f(pm, "uShadowColor", it.shadow_color)
                self._3f(pm, "uSkinSubColor", it.skin_sub_color)
                self._4f(pm, "uNipColor", it.nip_color)
                self._3f(pm, "uUnderhairColor", it.underhair_color)
                self._3f(pm, "uHairStart", it.hair_start)
                self._3f(pm, "uHairEnd", it.hair_end)
                self._1f(pm, "uHairGrad", it.hair_grad)
                self._1f(pm, "uFaceSoftNormal", it.face_soft)
                self._3f(pm, "uHeadCenter", it.head_center)
                self._1f(pm, "uOpacity", it.opacity)
                self._1f(pm, "uCutoff", it.cutoff)
                gl.glBindVertexArray(it.vao)
                gl.glDrawElements(GL_TRIANGLES, it.idx_count, GL_UNSIGNED_INT, ctypes.c_void_p(0))
            gl.glDisable(GL_POLYGON_OFFSET_FILL)
            gl.glDepthMask(GL_TRUE)

        draw_list(opaque, blend=False)
        draw_list(transp, blend=True)

        gl.glBindFramebuffer(GL_READ_FRAMEBUFFER, self.msaa_fbo)
        gl.glBindFramebuffer(GL_DRAW_FRAMEBUFFER, self.hdr_fbo)
        gl.glBlitFramebuffer(0, 0, w, h, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_NEAREST)

        # Pass 5: Bloom
        gl.glDisable(GL_DEPTH_TEST)
        gl.glDisable(GL_BLEND)
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.bloom_fbo[0])
        gl.glViewport(0, 0, self.bw, self.bh)
        gl.glUseProgram(self.prog_bloom_ext)
        self._tex(0, self.hdr_tex)
        self._1i(self.prog_bloom_ext, "uHDRTex", 0)
        self._1f(self.prog_bloom_ext, "uThreshold", 0.96)
        gl.glBindVertexArray(self.empty_vao)
        gl.glDrawArrays(GL_TRIANGLES, 0, 3)

        gl.glUseProgram(self.prog_blur1d)
        self._1i(self.prog_blur1d, "uTex", 0)
        for _ in range(2):
            gl.glBindFramebuffer(GL_FRAMEBUFFER, self.bloom_fbo[1])
            self._tex(0, self.bloom_tex[0])
            self._2f(self.prog_blur1d, "uDir", 1.0 / self.bw, 0.0)
            gl.glDrawArrays(GL_TRIANGLES, 0, 3)
            gl.glBindFramebuffer(GL_FRAMEBUFFER, self.bloom_fbo[0])
            self._tex(0, self.bloom_tex[1])
            self._2f(self.prog_blur1d, "uDir", 0.0, 1.0 / self.bh)
            gl.glDrawArrays(GL_TRIANGLES, 0, 3)

        # Pass 6: ACES Composite
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.out_fbo)
        gl.glViewport(0, 0, w, h)
        gl.glUseProgram(self.prog_comp)
        self._tex(0, self.hdr_tex)
        self._tex(1, self.bloom_tex[0])
        self._1i(self.prog_comp, "uHDRTex", 0)
        self._1i(self.prog_comp, "uBloomTex", 1)
        self._1f(self.prog_comp, "uExposure", 0.97 if mood == 2 else 1.04)
        self._1f(self.prog_comp, "uBloomStrength", 0.0 if backdrop == 2 else 0.16)
        gl.glDrawArrays(GL_TRIANGLES, 0, 3)

    def read_output_image(self) -> Image.Image:
        gl = self.gl
        gl.glBindFramebuffer(GL_FRAMEBUFFER, self.out_fbo)
        gl.glPixelStorei(GL_PACK_ALIGNMENT, 1)
        buf = (ctypes.c_ubyte * (self.width * self.height * 4))()
        gl.glReadPixels(0, 0, self.width, self.height, GL_RGBA, GL_UNSIGNED_BYTE, buf)
        return Image.frombytes("RGBA", (self.width, self.height), bytes(buf)).transpose(Image.FLIP_TOP_BOTTOM)


# ============================================================================
# 6. Card-Driven Character Builder (三枝 葵: Body Shape + Face Sculpt + Lingerie)
# ============================================================================

WEAR_FIELDS = ("Top", "Bot", "Bra", "Shorts", "Gloves", "Panst", "Socks", "ShoesInner", "ShoesOuter")
HAIR_FIELDS = ("Back", "Front", "Side", "Option")


def card_model_key(card, field, category, model_id, alias=None):
    links = card["links"]
    return links.get(field) or links.get(alias) or f"base|{category}|{model_id}"


def visibility(card, snapshot, kind, slot):
    state, suit = snapshot["clothingState"], snapshot["suit"]
    male = card["parameter"].get("sex") == 0
    if kind == "wear":
        half = slot not in (0, 4, 7, 8) if male else slot in (2, 3)
        if (male and slot == 2) or state == "nude" or (state == "half" and not half):
            return False
    explicit = snapshot["partVisibility"].get(f"{kind}/{slot}")
    if isinstance(explicit, bool):
        return explicit
    saved = card["status"]
    if suit == saved.get("coordinateType") and kind == "acc":
        values = saved.get("showAccessory", [])
        if slot < len(values):
            return values[slot] is not False
    return True


def garments(loader, card, snapshot):
    if snapshot["nativeParts"] is not None:
        rows = []
        for part in snapshot["nativeParts"]:
            kind, key = part["kind"], part["key"]
            if kind not in ("wear", "sub") or not part["visible"]:
                continue
            model = loader.get(key)
            if model and model["meshes"]:
                rows.append((0, part["slot"], key, model, part["material"]) if kind == "sub" else
                            (part["slot"], None, key, model, part["material"]))
        if any(row[3].get("NotBra") == 1 for row in rows):
            rows = [row for row in rows if row[0] != 2]
        return rows
    suit = snapshot["suit"]
    clothes = card["coords"][suit]["clothes"]
    parts = clothes.get("parts", [])[:9]
    prefix = f"outfit{suit}.ChaFileClothes.Clothes"
    top = parts[0].get("id") if parts else None
    sub = clothes.get("subPartsId") if top in (1, 2) else None
    rows = []
    for slot, item in enumerate(parts):
        item_id = item.get("id", 0)
        if not item_id or (slot == 0 and sub):
            continue
        field = prefix + WEAR_FIELDS[slot]
        key = card_model_key(card, field, min(105 + slot, 112), item_id,
                             prefix + "Pants" if slot == 5 else None)
        model = loader.get(key)
        if model and not model.get("empty") and model["meshes"]:
            rows.append((slot, None, key, model, item))
    if sub:
        name, category = ("Sailor", 200) if top == 1 else ("Jacket", 210)
        for index, item_id in enumerate(sub[:3]):
            key = card_model_key(card, prefix + name + "Sub" + "ABC"[index], category + index, item_id)
            model = loader.get(key)
            if model and model["meshes"]:
                rows.append((0, index, key, model, parts[0]))
    shoe = 7 if card["status"].get("shoesType") == 0 else 8
    if not any(row[0] == shoe for row in rows):
        shoe = 15 - shoe
    rows = [row for row in rows if (row[0] < 7 or row[0] == shoe)
            and visibility(card, snapshot, "wear", row[0])]
    if any(row[3].get("NotBra") == 1 for row in rows):
        rows = [row for row in rows if row[0] != 2]
    return rows


def coverage_image(loader, hashes):
    images = [image for hash_id in hashes if (image := loader.load_pil(hash_id)) is not None]
    if not images:
        return None
    size = max(im.width for im in images), max(im.height for im in images)
    result = np.full((size[1], size[0]), 255, dtype=np.uint8)
    for image in images:
        data = np.asarray(image.resize(size, Image.Resampling.BILINEAR))
        result = np.minimum(result, np.where(data[:, :, 3], data[:, :, 0], 255))
    return Image.fromarray(result).convert("RGBA")


def accessory_matrix(acc, head_model, body_model, anchors, world, rest, head_warp, curves, values, male):
    ref = (acc.get("parentKey") or "").lower()
    head_socket = head_model.get("sockets", {}).get(ref)
    body_socket = body_model.get("sockets", {}).get(ref)
    head = head_socket or (not body_socket and re.search("head|hair|ear|nose|mouth|megane", ref))
    joint = 2 if head else 0 if re.search("waist|kokan|dan", ref) else 1
    if not head and ref.endswith(("_l", "_r")):
        for pattern, index in (("wrist|hand|index|middle|ring", 5), ("elbo|forearm", 4),
                               ("arm|shoulder", 3), ("ankle|heel|foot", 8),
                               ("knee", 7), ("leg|thigh", 6)):
            if re.search(pattern, ref):
                joint = index + (6 if ref.endswith("_r") else 0)
                break
    socket = head_socket if head else body_socket
    if socket:
        parent_name = socket["parent"].lower()
        parent = np.asarray(socket["parentRest"], dtype=np.float32).reshape(4, 4)
        if head:
            parent = head_warp.get(parent_name, mat4_identity()) @ parent
        elif not male and (role := _bust_role(parent_name)) and curves.curves:
            parent = _build_bust_chain(curves, values)[role[1]][role[0]][0] @ parent
        else:
            sign = -1 if parent_name == "cf_s_siri_r" else 1
            for part in _shape_binding(parent_name):
                x, y, z, rx, ry, rz, sx, sy, sz = curves.evaluate("cf_a_" + part, values)
                parent = parent @ compose_trs(x * sign, y, z, rx, ry * sign, rz * sign, sx, sy, sz)
        offset = mat4_identity() if head else mat4_translate(-rest[joint])
        local = offset @ parent @ compose_pqs(socket["position"], socket["quaternion"], socket["scale"])
    elif head:
        point = head_model.get("anchors", {}).get(ref) or anchors.get("head/" + ref, [0, 0.265, 0])
        local = head_warp.get(ref, mat4_identity()) @ mat4_translate(point)
    else:
        local = mat4_translate(np.asarray(anchors.get(ref, rest[joint])) - rest[joint])
    matrix = world[joint] @ local
    move = acc.get("addMove") or []
    if len(move) > 2 and isinstance(move[0], int):
        move = move[2] or []
    elif len(move) == 2 and all(isinstance(group, list) for group in move):
        move = move[0] + move[1]
    for start in (0, 3):
        if start >= len(move) or not move[start]:
            break
        pos = finite_vector(move[start], 3, (0, 0, 0))
        rot = finite_vector(move[start + 1] if start + 1 < len(move) else None, 3, (0, 0, 0))
        scale = finite_vector(move[start + 2] if start + 2 < len(move) else None, 3, (1, 1, 1))
        matrix = matrix @ compose_trs(*(p * 0.01 for p in pos), *rot, *scale)
    return matrix


def build_card_character(renderer, loader, card, snapshot):
    db = loader.db
    male = card["parameter"].get("sex") == 0
    suit = snapshot["suit"]
    body_model = loader["base|mbody|1" if male else "base|body|1"]
    curves = BodyCurves(body_model.get("shapeCurves", {}))
    body_vals = list(card["body"]["shapeValueBody"])
    stand = float(np.clip(card["status"].get("nipStandRate", 0.0), 0.0, 1.0))
    if male:
        body_vals[0] = 0.6 if card["parameter"].get("exType", 0) == 0 else 1.0
    else:
        body_vals[13] += (1.0 - body_vals[13]) * stand

    anchors = {} if male else dict(db["anchors"])
    anchors.update(body_model.get("anchors", {}))
    world_joints, skin_mats, rest_joints, _fig_scale = compute_skeleton_pose(anchors, curves, body_vals, snapshot["pose"])

    head_id = card["face"].get("headId", 0)
    head_key = card_model_key(card, "ChaFileFace.headId", 100, head_id)
    head_model = loader.get(head_key) or loader["base|100|0"]
    face_mats, head_warp = compute_face_matrices(head_model.get("rig", []), head_model.get("shapes", {}), card["face"]["shapeValueFace"])

    head_world = world_joints[2]
    faceup_pos = np.array(head_model.get("anchors", {}).get("cf_j_faceup_ty", [0.0, 0.05, 0.006]), dtype=np.float32)
    hair_local = mat4_translate(faceup_pos)
    warp_fu = head_warp.get("cf_j_faceup_ty", head_warp.get("cf_j_facebase"))
    if warp_fu is not None:
        hair_local = warp_fu @ hair_local
    hair_world = head_world @ hair_local

    # Card colors (matching MistlightStudio/source/native.js)
    b = card["body"]
    f = card["face"]
    skin_raw = srgb_to_linear(card_rgb(b.get("skinMainColor"), (1.0, 226/255, 213/255)))
    warm = srgb_to_linear((1.0, 230/255, 217/255))
    skin_lin = skin_raw if snapshot["skinColorEdited"] else tuple(a * 0.80 + b * 0.20 for a, b in zip(skin_raw, warm))
    skin_sub_lin = srgb_to_linear(card_rgb(b.get("skinSubColor"), (0.91, 0.61, 0.56)))
    mnpb_lin = tuple(skin_lin[i] * 0.68 + skin_sub_lin[i] * 0.32 for i in range(3))
    nip = b.get("nipColor") or []
    nip_lin = (*srgb_to_linear(nip[:3] if len(nip)>=3 else (217/255, 135/255, 133/255)),
               float(np.clip(nip[3] if len(nip)>3 else 1.0, 0.0, 1.0)))
    uh_lin = srgb_to_linear(card_rgb(b.get("underhairColor"), (0.30, 0.24, 0.22)))
    areola_size = float(np.clip(b.get("areolaSize", 0.5), 0.0, 1.0))
    nip_gloss = max(0.0, min(1.0, float(b.get("nipGlossPower", 0.5))))
    body_det_pow = float(np.clip(b.get("detailPower", 0.5), 0.0, 1.0))

    def tex(hash_id, srgb=True, clamp=False):
        return renderer.asset_texture(loader, hash_id, srgb, clamp)

    def composite(key, make_image):
        return renderer.texture((snapshot["assetKey"], key), make_image)

    appearance = snapshot["cardDigest"]
    face_overlay = composite(("makeup", appearance, suit), lambda: loader.face_overlay(card, suit))
    body_maps = body_model.get("skinMaps", {})
    body_style = {} if male else loader.get(f"base|420|{b.get('detailId', 0)}", {})
    face_style = loader.get(f"base|400|{f.get('detailId', 0)}", {})
    body_detail_tex = tex(body_maps.get("detailMask"), srgb=False)
    body_line_tex = tex(body_style.get("line") or body_maps.get("lineMask") or db.get("bodyLine"), srgb=False)
    nip_id = b.get("nipId", 0)
    nip_model = loader.get(card_model_key(card, "ChaFileBody.nipId", 423, nip_id)) or loader.get(f"base|nip|{nip_id}") or loader.get("base|nip|0", {})
    nip_tex = 0 if male else tex(nip_model.get("image"), srgb=False, clamp=True)
    uh_id = b.get("underhairId", 0)
    uh_model = loader.get(card_model_key(card, "ChaFileBody.underhairId", 424, uh_id)) or loader.get(f"base|underhair|{uh_id}", {})
    uh_tex = tex(uh_model.get("image"), clamp=True) if not male and uh_id > 0 else 0

    iris_l_tex = composite(("iris_l", appearance), lambda: loader.composite_iris(card))
    iris_r_tex = composite(("iris_r", appearance), lambda: loader.composite_iris(card, right=True))
    sclera_tex = composite(("sclera", appearance), lambda: loader.composite_sclera(card))
    brow_tex = tex(loader.get(card_model_key(card, "ChaFileFace.eyebrowId", 406, f.get("eyebrowId", 0)), {}).get("image"))
    lash_up_tex = tex(loader.get(card_model_key(card, "ChaFileFace.eyelineUpId", 412, f.get("eyelineUpId", 0)), {}).get("image"))
    lash_dn_tex = tex(loader.get(card_model_key(card, "ChaFileFace.eyelineDownId", 413, f.get("eyelineDownId", 0)), {}).get("image"))
    nose_tex = tex(loader.get(card_model_key(card, "ChaFileFace.noseId", 414, f.get("noseId", 0)), {}).get("image"))

    wear = garments(loader, card, snapshot)
    masks = {}
    for name in ("Body", "Bra", "Inner"):
        hashes = tuple(sorted({h for _, _, _, m, _ in wear if (h := m.get(f"Over{name}Mask"))}))
        masks[name] = renderer.texture(("coverage", hashes), lambda: coverage_image(loader, hashes), srgb=False) if hashes else 0

    def mesh_geometry(sub, deform=False):
        pos = np.frombuffer(sub["p"], dtype=np.float32).reshape(-1, 3)
        norm = np.frombuffer(sub["n"], dtype=np.float32).reshape(-1, 3)
        uv = np.frombuffer(sub["uv"], dtype=np.float32).reshape(-1, 2)
        if deform and sub.get("si") and sub.get("sw"):
            pos, norm = apply_body_shape(pos, norm, sub, curves, body_vals, male)
            si = np.frombuffer(sub["si"], dtype=np.uint8).reshape(-1, 4)
            sw = np.frombuffer(sub["sw"], dtype=np.float32).reshape(-1, 4)
            pos, norm = apply_lbs(pos, norm, si, sw, skin_mats)
        return pos, norm, uv

    def upload(pos, norm, uv, pt, matrix, cast=True, **extra):
        tri = np.frombuffer(pt.get("tri") or pt["f"], dtype=np.uint32)
        if cast and len(tri):
            points = pos[np.unique(tri)]
            renderer.casters.append(points @ matrix[:3, :3].T + matrix[:3, 3])
        return renderer.upload_mesh(pos, norm, uv, tri, **extra)

    identity = mat4_identity()
    def excluded(sub):
        return re.search("gag_eye|namida|kage|shadowcaster", sub["name"], re.I)

    brow_lin = srgb_to_linear(card_rgb(f.get("eyebrowColor"), (0.40, 0.35, 0.35)))
    lash_lin = srgb_to_linear(card_rgb(f.get("eyelineColor"), (0.28, 0.24, 0.28)))
    nose_lin = srgb_to_linear((0.66, 0.46, 0.43))

    # Body material and garment coverage are shared by color, depth and shadow passes.
    for sub in body_model["meshes"] if visibility(card, snapshot, "body", 0) else []:
        name = sub["name"].lower()
        if excluded(sub) or (male and name in ("o_mnpa", "o_mnpb")):
            continue
        pos, norm, uv = mesh_geometry(sub, deform=True)
        main_body = name in ("o_body_a", "cf_o_body", "o_body")
        cast = name not in ("o_mnpa", "o_mnpb", "o_tang")
        uv1 = np.frombuffer(sub["uv1"], dtype=np.float32).reshape(-1, 2) if "uv1" in sub else None
        uv2 = np.frombuffer(sub["uv2"], dtype=np.float32).reshape(-1, 2) if "uv2" in sub else None
        vc = np.frombuffer(sub["vc"], dtype=np.uint8) if len(sub.get("vc", b"")) == len(pos) else None
        for pt in sub["parts"]:
            vao, count = upload(pos, norm, uv, pt, identity, cast, uv1=uv1, uv2=uv2, vc=vc)
            if main_body:
                renderer.items.append(DrawItem(
                    name, vao, count, identity, mat_type=1, group="body",
                    main_tex=tex(pt.get("t") or body_maps.get("albedo") or db.get("bodyTex")),
                    detail_tex=body_detail_tex, body_line_tex=body_line_tex, nip_tex=nip_tex, underhair_tex=uh_tex,
                    base_color=skin_lin, skin_sub_color=skin_sub_lin, nip_color=nip_lin, underhair_color=uh_lin,
                    body_detail_power=body_det_pow, areola_size=areola_size, nip_gloss=nip_gloss,
                    cutoff=0.0, coverage=masks["Body"],
                ))
            else:
                color = srgb_to_linear((0.91, 0.55, 0.57)) if name == "o_tang" else mnpb_lin
                renderer.items.append(DrawItem(
                    name, vao, count, identity, mat_type=1, group="body",
                    base_color=color, skin_sub_color=skin_sub_lin, cast_shadow=cast,
                    pelvis_cleft=float(name == "o_mnpb"), cutoff=0.0,
                ))

    for slot, sub_slot, key, model, part_cfg in wear:
        colors = part_cfg.get("colorInfo", [])
        coverage = masks["Bra"] if slot == 2 else masks["Inner"] if sub_slot == 0 else 0
        for sub in model["meshes"]:
            name = sub["name"].lower()
            if excluded(sub) or name in ("o_shorts_c", "n_bot_c") or (slot in (1, 2, 3, 5) and name.endswith("_c")):
                continue
            pos, norm, uv = mesh_geometry(sub, deform=True)
            for pt in sub["parts"]:
                vao, count = upload(pos, norm, uv, pt, identity)
                defaults = (pt.get("c") or {}) if isinstance(pt.get("c"), dict) else {}
                tints = [srgb_to_linear(card_rgb(colors[i].get("baseColor") if i < len(colors) else None,
                                                 card_rgb(defaults.get(field))))
                         for i, field in enumerate(("_Color", "_Color2", "_Color3"))]
                lace = re.search("lace|bra_09|shorts_09|sheer|mesh|レース|シースルー",
                                 pt["m"] + " " + name + " " + model["name"], re.I)
                renderer.items.append(DrawItem(
                    f"{key}/{name}", vao, count, identity, mat_type=0, group="wear",
                    main_tex=tex(pt.get("t") or model.get("listTex")), mask_tex=tex(pt.get("cm"), False),
                    detail_tex=tex(pt.get("dm") or pt.get("lm"), False), coverage=coverage,
                    base_color=tints[0], color2=tints[1], color3=tints[2], cutoff=0.50 if lace else 0.42,
                ))

    # 3. Head (base|100|0) with exact face sculpt
    for sub in head_model["meshes"] if visibility(card, snapshot, "head", 0) else []:
        sname = sub["name"].lower()
        if excluded(sub):
            continue
        pos = np.frombuffer(sub["p"], dtype=np.float32).reshape(-1, 3).copy()
        norm = np.frombuffer(sub["n"], dtype=np.float32).reshape(-1, 3).copy()
        uv = np.frombuffer(sub["uv"], dtype=np.float32).reshape(-1, 2)
        pos, norm = warp_face_mesh(pos, norm, sub, face_mats, head_warp)
        for pt in sub["parts"]:
            mname = pt["m"].lower()
            layer = re.search("sirome|hitomi|eyeline|mayuge|noseline|tooth", mname)
            vao, count = upload(pos, norm, uv, pt, head_world, not layer)
            if sname == "cf_o_face" or mname.startswith("cf_m_face_"):
                face_hash = pt.get("t") or head_model.get("listTex") or db.get("faceTex")
                face_tex = tex(face_hash)
                dm, lm = pt.get("dm"), face_style.get("line") or pt.get("lm")
                renderer.items.append(DrawItem(
                    sname, vao, count, head_world, mat_type=2, group="head",
                    main_tex=face_tex, detail_tex=tex(dm, False),
                    body_line_tex=tex(lm, False),
                    skin_overlay=face_overlay, skin_sub_color=skin_sub_lin,
                    body_detail_power=float(np.clip(f.get("detailPower", 0.5), 0.0, 1.0)),
                    base_color=skin_lin, face_soft=0.78 if snapshot["softFace"] else 0.0, cutoff=0.0,
                ))
            elif "sirome" in mname:
                renderer.items.append(DrawItem(
                    sname, vao, count, head_world, mat_type=5, group="head",
                    main_tex=sclera_tex, base_color=(1.0, 1.0, 1.0), cutoff=0.05, cast_shadow=False,
                ))
            elif "hitomi" in mname:
                is_r = "_r" in sname
                renderer.items.append(DrawItem(
                    sname, vao, count, head_world, mat_type=4, group="head",
                    main_tex=iris_r_tex if is_r else iris_l_tex, base_color=(1.0, 1.0, 1.0),
                    transparent=True, depth_write=False, cutoff=0.02, poly_offset=-1.0, render_order=10, cast_shadow=False,
                ))
            elif "eyeline" in mname:
                is_low = ("low" in sname) or ("down" in mname)
                renderer.items.append(DrawItem(
                    sname, vao, count, head_world, mat_type=5, group="head",
                    main_tex=lash_dn_tex if is_low else lash_up_tex, base_color=lash_lin,
                    transparent=True, depth_write=False, cutoff=0.02, poly_offset=-1.8, render_order=20, cast_shadow=False,
                ))
            elif "mayuge" in mname:
                renderer.items.append(DrawItem(
                    sname, vao, count, head_world, mat_type=5, group="head",
                    main_tex=brow_tex, base_color=brow_lin,
                    transparent=True, depth_write=False, cutoff=0.02, poly_offset=-1.5, render_order=25, cast_shadow=False,
                ))
            elif "noseline" in mname:
                renderer.items.append(DrawItem(
                    sname, vao, count, head_world, mat_type=5, group="head",
                    main_tex=nose_tex, base_color=nose_lin,
                    opacity=0.45, transparent=True, depth_write=False, cutoff=0.005, poly_offset=-1.2, render_order=15, cast_shadow=False,
                ))
            else:
                mtex = tex(pt.get("t"))
                renderer.items.append(DrawItem(
                    sname, vao, count, head_world, mat_type=0, group="head",
                    main_tex=mtex, base_color=(0.9, 0.88, 0.88), cutoff=0.42, cast_shadow=not layer,
                ))

    prepared = snapshot["nativeParts"]
    if prepared is None:
        hair = [(card_model_key(card, "ChaFileHair.Hair" + HAIR_FIELDS[slot], 101 + slot, part.get("id", 0)), part)
                for slot, part in enumerate(card["hair"]["parts"][:4]) if visibility(card, snapshot, "hair", slot)]
    else:
        hair = [(row["key"], row["material"]) for row in prepared if row["kind"] == "hair" and row["visible"]]
    for key, part in hair:
        model = loader.get(key)
        if not model or model.get("empty"):
            continue
        base = srgb_to_linear(card_rgb(part.get("baseColor")))
        start_color, end_color = part.get("startColor"), part.get("endColor")
        grad = bool(start_color and end_color and not is_stub_color(start_color) and not is_stub_color(end_color))
        for sub in model["meshes"]:
            if excluded(sub):
                continue
            pos, norm, uv = mesh_geometry(sub)
            for pt in sub["parts"]:
                vao, count = upload(pos, norm, uv, pt, hair_world)
                renderer.items.append(DrawItem(
                    f"{key}/{sub['name']}", vao, count, hair_world, mat_type=3, group="hair",
                    main_tex=tex(pt.get("t") or model.get("listTex")), mask_tex=tex(pt.get("cm"), False),
                    detail_tex=tex(pt.get("dm"), False), tex2=tex(pt.get("t2"), False),
                    base_color=base, color2=base, color3=base, hair_grad=float(grad),
                    hair_start=srgb_to_linear(card_rgb(start_color)), hair_end=srgb_to_linear(card_rgb(end_color)),
                    cutoff=0.42,
                ))

    if prepared is None:
        accessories = [(card_model_key(card, f"outfit{suit}.accessory{slot}.ChaFileAccessory.PartsInfo.id",
                                       part.get("type"), part.get("id", 0)), part)
                       for slot, part in enumerate(card["coords"][suit]["accessories"].get("parts", [])[:20])
                       if part.get("type", 0) not in (0, 120) and visibility(card, snapshot, "acc", slot)]
    else:
        accessories = [(row["key"], row["material"]) for row in prepared if row["kind"] == "acc" and row["visible"]]
    for key, acc in accessories:
        model = loader.get(key)
        if not model or not model["meshes"]:
            continue
        matrix = accessory_matrix(acc, head_model, body_model, anchors, world_joints, rest_joints,
                                  head_warp, curves, body_vals, male)
        colors = acc.get("color") or []
        for sub in model["meshes"]:
            if excluded(sub):
                continue
            pos, norm, uv = mesh_geometry(sub)
            for pt in sub["parts"]:
                vao, count = upload(pos, norm, uv, pt, matrix)
                defaults = pt.get("c") or {}
                tints = [srgb_to_linear(card_rgb(colors[i] if i < len(colors) else None,
                                                 card_rgb(defaults.get(field))))
                         for i, field in enumerate(("_Color", "_Color2", "_Color3"))]
                renderer.items.append(DrawItem(
                    f"{key}/{sub['name']}", vao, count, matrix, mat_type=6, group="acc",
                    main_tex=tex(pt.get("t") or model.get("listTex")), mask_tex=tex(pt.get("cm"), False),
                    detail_tex=tex(pt.get("dm"), False), base_color=tints[0], color2=tints[1], color3=tints[2],
                    cutoff=0.42,
                ))
    return sum(it.idx_count // 3 for it in renderer.items)

def finite_number(value, default, low, high):
    if not isinstance(value, (int, float)) or not math.isfinite(value):
        value = default
    return min(high, max(low, value))


def finite_vector(value, length, default):
    if not isinstance(value, (list, tuple)) or len(value) != length:
        return tuple(default)
    return tuple(finite_number(x, d, -1000, 1000) for x, d in zip(value, default))


def frame_options(data):
    if not isinstance(data, dict):
        raise ValueError("渲染快照无效")
    result = {}
    groups = {"mood": ("sky", "warm", "night"), "backdrop": ("studio", "beach", "alpha"),
              "shadowQuality": ("4k", "2k"), "overlayMode": (None, "beach_alpha", "opaque", "alpha"),
              "quality": ("fine", "drag"), "format": ("png", "webp")}
    for field, choices in groups.items():
        choice = data.get(field)
        result[field] = choice if choice in choices else choices[0]
    result["width"] = int(finite_number(data.get("width"), 900, 64, 2400))
    result["height"] = int(finite_number(data.get("height"), 1120, 64, 2400))
    result["shadowSoftness"] = finite_number(data.get("shadowSoftness"), 1.0, 0.4, 2.0)
    result["useSSAO"] = data.get("useSSAO") is not False
    result["light"] = tuple(float(np.clip(v, -1, 1)) for v in finite_vector(data.get("light"), 2, (0.44, 0.32)))

    camera = data.get("camera") if isinstance(data.get("camera"), dict) else {}
    target = np.asarray(finite_vector(camera.get("target"), 3, (0, 1.24, 0)))
    eye = np.asarray(finite_vector(camera.get("pos"), 3, (0, 1.30, 2.26)))
    if np.linalg.norm(eye - target) < 0.001:
        eye = target + (0, 0, 2.08)
    root_pos = np.asarray(finite_vector(camera.get("rootPos"), 3, (0, 0, 0)))
    root_scale, near, far = (camera.get("rootScale", 1.0), camera.get("near", 0.08), camera.get("far", 180.0))
    fov = camera.get("fov", 29)
    if not all(type(value) in (int, float) and math.isfinite(value) for value in (root_scale, near, far, fov)):
        raise ValueError("相机缩放、视角或裁剪面无效")
    if not (root_scale > 0 and 0 < near < far and 0 < fov < 180):
        raise ValueError("相机需要正缩放、有效视角和 0 < near < far")
    local_near, local_far = near / root_scale, far / root_scale
    if not (0 < local_near < local_far < np.finfo(np.float32).max):
        raise ValueError("角色局部相机裁剪面超出可渲染范围")
    result["camera"] = ((eye - root_pos) / root_scale, (target - root_pos) / root_scale,
                        fov, local_near, local_far)
    result["floorY"] = (-0.011 - root_pos[1]) / root_scale
    return result


def snapshot_options(data):
    result = frame_options(data)
    state = data.get("clothingState")
    result["clothingState"] = state if state in ("full", "half", "nude") else "full"
    result["suit"] = int(finite_number(data.get("suit"), 0, 0, 127))
    result["softFace"] = data.get("softFace") is not False
    result["skinColorEdited"] = data.get("skinColorEdited") is True
    parts = data.get("nativeParts")
    result["nativeParts"] = None
    if parts is not None:
        if not isinstance(parts, list) or len(parts) > 64:
            raise ValueError("快照部件索引无效")
        rows = []
        limits = {"wear": 9, "sub": 3, "hair": 4, "acc": 48}
        for row in parts:
            if not isinstance(row, dict):
                raise ValueError("快照部件无效")
            kind, slot, key = row.get("kind"), row.get("slot"), row.get("key")
            if (not isinstance(kind, str) or kind not in limits or not isinstance(slot, int) or
                not 0 <= slot < limits[kind] or not isinstance(key, str) or len(key) > 240 or
                not isinstance(row.get("material"), dict)):
                raise ValueError("快照部件索引无效")
            rows.append(row)
        result["nativeParts"] = rows
    visible = data.get("partVisibility")
    result["partVisibility"] = {k: v for k, v in (visible.items() if isinstance(visible, dict) else ())
                                if isinstance(k, str) and isinstance(v, bool)
                                and re.fullmatch(r"(?:head|body|hair|wear|acc)/\d{1,2}", k)}
    pose = data.get("pose") if isinstance(data.get("pose"), dict) else {}
    result["pose"] = {}
    for field in ("bones", "offsets"):
        values = pose.get(field)
        if isinstance(values, dict):
            result["pose"][field] = {k: v for k, v in values.items() if isinstance(k, str) and
                                     (k in JOINTS or re.fullmatch(r"cf_j_[a-z0-9_]{1,30}", k))}
    return result


class NativeGLSession:
    """Owns GL objects on the service thread."""
    def __init__(self, hwnd, hdc, gl, window):
        self.hwnd, self.hdc, self.gl, self.window = hwnd, hdc, gl, window
        self.status = {"available": True, "gpu": gl.glGetString(GL_RENDERER).decode(),
                       "glVersion": gl.glGetString(GL_VERSION).decode(),
                       "shadowMax": min(4096, gl.integer(0x0D33))}
        self.renderer = None
        self.assets = None
        self.asset_key = None
        self.scene = None
        self.preview = None
        self.next_frame = 0.0

    def close(self):
        if self.assets:
            self.assets.close()

    def render_snapshot(self, data, paths, interactive=False, force_png=False):
        start = time.perf_counter()
        options = snapshot_options(data)
        if force_png:
            options["format"] = "png"
        if interactive:
            options["overlayMode"] = None
        encoded = data.get("cardBase64")
        if not isinstance(encoded, str) or not 0 < len(encoded) <= MAX_CARD_BASE64:
            raise ValueError("人物卡 Base64 为空或超出 24 MiB")
        card_bytes = base64.b64decode(encoded, validate=True)
        if len(card_bytes) > MAX_CARD_BYTES:
            raise ValueError("人物卡超出 24 MiB")
        options["cardDigest"] = sha256(card_bytes).hexdigest()
        asset_files = []
        for path in paths:
            path = path.resolve()
            stat = path.stat()
            asset_files.append((path, stat.st_size, stat.st_mtime_ns))
        options["assetKey"] = asset_key = tuple(asset_files)
        if self.renderer is None:
            self.renderer = NativeGLRenderer(self.gl)
        renderer = self.renderer
        appearance = (asset_key, *(options[k] for k in ("cardDigest", "suit", "clothingState",
                                                       "partVisibility", "pose", "softFace", "skinColorEdited", "nativeParts")))
        cached = next((scene for scene in (self.scene, self.preview and self.preview[0])
                       if scene and scene[0] == appearance), None)
        if cached is None:
            if self.asset_key != asset_key:
                pool = AssetPool(paths)
                if self.assets:
                    self.assets.close()
                self.assets, self.asset_key = pool, asset_key
            card = read_kks_card(card_bytes)
            if options["suit"] >= len(card["coords"]):
                raise ValueError("套装索引超出人物卡范围")
            renderer.items, renderer.mesh_objects, renderer.casters, renderer.scene_textures = [], [], [], set()
            try:
                tris = build_card_character(renderer, self.assets, card, options)
            except BaseException:
                renderer.release_meshes(renderer.mesh_objects)
                self.prune_textures()
                raise
            scene_key = sha256(json.dumps(appearance, default=os.fspath, sort_keys=True).encode("utf-8")).hexdigest()
            cached = (appearance, renderer.items, renderer.mesh_objects, renderer.casters,
                      renderer.scene_textures, tris, card["name"], scene_key)

        old_scenes = (self.scene, self.preview and self.preview[0])
        if interactive:
            self.preview = (cached, options)
        else:
            self.scene = cached
        retained = (self.scene, self.preview and self.preview[0])
        for old in {id(scene): scene for scene in old_scenes if scene}.values():
            if all(old is not scene for scene in retained):
                renderer.release_meshes(old[2])
        self.prune_textures()
        if interactive:
            self.window.update(visible=True, dirty=True, yaw=0.0, pitch=0.0, zoom=1.0)
            user32.ShowWindow(self.hwnd, 5)
            try:
                self.draw_window(force=True)
            except Exception:
                self.window["visible"] = False
                user32.ShowWindow(self.hwnd, 0)
                raise
            return {"opened": True, **self.status}

        return self.encode_frame(cached, options, start)

    def render_cached_frame(self, data):
        start = time.perf_counter()
        if not isinstance(data, dict):
            raise ValueError("渲染快照无效")
        if self.scene is None or data.get("sceneKey") != self.scene[7]:
            return {"needScene": True}
        fields = {"sceneKey", "camera", "light", "mood", "backdrop", "overlayMode", "shadowQuality",
                  "shadowSoftness", "useSSAO", "width", "height", "quality", "format"}
        if data.keys() - fields:
            raise ValueError("相机帧包含非渲染参数")
        return self.encode_frame(self.scene, frame_options(data), start)

    def encode_frame(self, scene, options, start):
        renderer = self.renderer
        rendered = time.perf_counter()
        self.prepare_scene(scene, options, options["width"], options["height"])
        self.draw(options, options["camera"])
        image = renderer.read_output_image()
        readback = time.perf_counter()
        output = io.BytesIO()
        if options["quality"] == "drag" and options["format"] == "webp":
            image.save(output, format="WEBP", quality=82, method=0)
            mime = "image/webp"
        else:
            image.save(output, format="PNG", compress_level=2)
            mime = "image/png"
        finished = time.perf_counter()
        return output.getvalue(), {
            "sceneKey": scene[7], "mime": mime,
            "width": image.width, "height": image.height, "ms": round((finished - start) * 1000, 1),
            "frameMs": round((readback - rendered) * 1000, 1), "encodeMs": round((finished - readback) * 1000, 1),
            "triangles": scene[5], "name": scene[6],
            "shadowSize": renderer.shadow_size, "gpu": self.status["gpu"], "glVersion": self.status["glVersion"],
        }

    def prune_textures(self):
        keep = set()
        for scene in (self.scene, self.preview and self.preview[0]):
            if scene:
                keep.update(scene[4])
        self.renderer.prune_textures(keep)

    def prepare_scene(self, scene, options, width, height):
        appearance, items, buffers, casters, textures, tris, name, scene_id = scene
        renderer = self.renderer
        renderer.scene_id, renderer.items, renderer.casters = scene_id, items, casters
        renderer.set_shadow_size(options["shadowQuality"])
        renderer.resize(width, height)

    def draw(self, options, camera):
        backdrop = ("beach", "studio", "alpha").index(options["backdrop"])
        mode = options["overlayMode"]
        if mode == "alpha":
            backdrop = 2
        elif mode == "beach_alpha":
            backdrop = 3
        elif mode == "opaque":
            backdrop = 4 if options["backdrop"] == "studio" else 0
        self.renderer.render_frame(*camera, options["light"], ("sky", "warm", "night").index(options["mood"]),
                                   backdrop, options["shadowSoftness"], options["useSSAO"],
                                   options["floorY"] if backdrop in (3, 4) else 0.0)

    def draw_window(self, force=False):
        if not self.window["visible"]:
            if self.preview:
                scene = self.preview[0]
                self.preview = None
                if scene is not self.scene:
                    self.renderer.release_meshes(scene[2])
                    self.prune_textures()
            return
        now = time.perf_counter()
        if not self.window["dirty"] or (not force and now < self.next_frame):
            return
        rect = wintypes.RECT()
        user32.GetClientRect(self.hwnd, ctypes.byref(rect))
        width, height = rect.right, rect.bottom
        if width < 1 or height < 1:
            return
        self.window["dirty"] = False
        self.next_frame = now + 1 / 60
        scene, options = self.preview
        eye, target, fov, near, far = options["camera"]
        delta = np.asarray(eye) - target
        distance = float(np.linalg.norm(delta))
        yaw = math.atan2(delta[0], delta[2]) + self.window["yaw"]
        pitch = np.clip(math.asin(delta[1] / distance) + self.window["pitch"], -1.5, 1.5)
        distance *= self.window["zoom"]
        eye = np.asarray(target) + distance * np.array([math.cos(pitch) * math.sin(yaw), math.sin(pitch),
                                                        math.cos(pitch) * math.cos(yaw)])
        scale = min(1.0, 960 / max(width, height))
        self.prepare_scene(scene, options, max(1, round(width * scale)), max(1, round(height * scale)))
        self.draw(options, (eye, target, fov, near, far))
        gl, renderer = self.gl, self.renderer
        gl.glBindFramebuffer(GL_READ_FRAMEBUFFER, renderer.out_fbo)
        gl.glBindFramebuffer(GL_DRAW_FRAMEBUFFER, 0)
        gl.glBlitFramebuffer(0, 0, renderer.width, renderer.height, 0, 0, width, height,
                             GL_COLOR_BUFFER_BIT, GL_LINEAR)
        gdi32.SwapBuffers(self.hdc)


class NativeGLService:
    """Lazily starts one worker for all renders and the optional GPU window."""
    def __init__(self, asset_paths=None):
        self._paths = None if asset_paths is None else tuple(map(Path, asset_paths))
        self._jobs = Queue(maxsize=3)
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._ready = Future()
        self._worker = None
        self._window_open = threading.Event()

    def status(self):
        try:
            with self._lock:
                if self._stop.is_set():
                    raise RuntimeError("原生渲染服务已关闭")
                if self._worker is None:
                    self._worker = threading.Thread(target=self._run, name="Mistlight Native GL", daemon=True)
                    self._worker.start()
            return self._ready.result()
        except Exception as exc:
            return {"available": False, "gpu": "", "glVersion": "", "shadowMax": 0, "error": str(exc)}

    def _run(self):
        msg = MSG()
        try:
            with create_wgl_context() as context:
                session = NativeGLSession(*context)
                self._ready.set_result(session.status)
                try:
                    while not self._stop.is_set():
                        while user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 1):
                            user32.TranslateMessage(ctypes.byref(msg))
                            user32.DispatchMessageW(ctypes.byref(msg))
                        try:
                            session.draw_window()
                        except Exception:
                            session.window["visible"] = False
                            user32.ShowWindow(session.hwnd, 0)
                            self._window_open.clear()
                            raise
                        if not session.window["visible"]:
                            self._window_open.clear()
                        try:
                            future, operation, args = self._jobs.get(timeout=0.008 if session.window["visible"] else 0.1)
                        except Empty:
                            continue
                        try:
                            result = getattr(session, operation)(*args)
                            if operation == "render_snapshot" and args[2]:
                                self._window_open.set()
                            future.set_result(result)
                        except Exception as exc:
                            future.set_exception(exc)
                finally:
                    session.close()
        except Exception as exc:
            if not self._ready.done():
                self._ready.set_exception(exc)
        finally:
            with self._lock:
                self._stop.set()
                self._window_open.clear()
                while not self._jobs.empty():
                    future, _, _ = self._jobs.get_nowait()
                    future.set_exception(RuntimeError("原生渲染服务已关闭"))

    def _request(self, operation, *args):
        status = self.status()
        if not status["available"]:
            raise RuntimeError(status["error"])
        future = Future()
        with self._lock:
            if self._stop.is_set():
                raise RuntimeError("原生渲染服务已关闭")
            if self._jobs.full():
                raise RuntimeError("原生渲染忙，请稍后重试")
            self._jobs.put_nowait((future, operation, args))
        return future.result()

    def _request_scene(self, snapshot, paths, interactive=False, force_png=False):
        if not isinstance(snapshot, dict):
            raise ValueError("渲染快照无效")
        if paths is None:
            paths = self._paths if self._paths is not None else select_assets(discover_assets(), snapshot.get("bankNames"))
        return self._request("render_snapshot", snapshot, tuple(map(Path, paths)), interactive, force_png)

    def render_snapshot(self, snapshot, asset_paths=None):
        """Return PNG bytes and timings for a single Studio snapshot."""
        return self._request_scene(snapshot, asset_paths, force_png=True)

    @staticmethod
    def _base64_frame(result):
        image, metadata = result
        return {**metadata, "image": base64.b64encode(image).decode("ascii")}

    def render_png_base64(self, snapshot, asset_paths=None):
        return self._base64_frame(self._request_scene(snapshot, asset_paths))

    def render_cached_frame(self, frame_req):
        result = self._request("render_cached_frame", frame_req)
        return result if isinstance(result, dict) else self._base64_frame(result)

    def open_interactive(self, snapshot, asset_paths=None):
        return self._request_scene(snapshot, asset_paths, interactive=True)

    def wait_for_window(self):
        while self._window_open.is_set():
            self._stop.wait(0.1)

    def close(self):
        with self._lock:
            self._stop.set()
        if self._worker is not None:
            self._worker.join()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets", type=Path, action="append", help="Ordered asset layer. Repeat for additional banks.")
    parser.add_argument("--card", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("native-gl.png"))
    parser.add_argument("--width", type=int, default=1200)
    parser.add_argument("--height", type=int, default=1500)
    parser.add_argument("--suit", type=int, default=0)
    parser.add_argument("--nude", action="store_true")
    parser.add_argument("--full-body", action="store_true", help="Use a head-to-toe camera")
    parser.add_argument("--interactive", action="store_true")
    parser.add_argument("--shadow", choices=("4k", "2k"), default="4k")
    parser.add_argument("--backdrop", choices=("studio", "beach", "alpha"), default="studio")
    args = parser.parse_args()
    snapshot = dict(cardBase64=base64.b64encode(args.card.read_bytes()).decode("ascii"),
                    suit=args.suit, width=args.width, height=args.height, shadowQuality=args.shadow,
                    clothingState="nude" if args.nude else "full", backdrop=args.backdrop)
    if args.full_body:
        snapshot["camera"] = {"pos": (0, 1.23, 4.15), "target": (0, 0.95, 0), "fov": 29}
    with NativeGLService(args.assets) as service:
        status = service.status()
        if not status["available"]:
            parser.exit(1, status["error"] + "\n")
        print(f"[Native GL] {status['gpu']} | OpenGL {status['glVersion']}", flush=True)
        if args.interactive:
            service.open_interactive(snapshot)
            print("[Interactive] Drag: orbit | Wheel: zoom | Esc: close", flush=True)
            service.wait_for_window()
        else:
            path = png_output_path(args.output)
            png, info = service.render_snapshot(snapshot)
            path.write_bytes(png)
            print(f"[Rendered] {info['name']} | {info['width']}×{info['height']} | shadow {info['shadowSize']} | "
                  f"{info['triangles']:,} triangles | {info['frameMs']:.1f} ms frame/readback, "
                  f"{info['ms']:.1f} ms end to end | {path}", flush=True)


if __name__ == "__main__":
    main()
