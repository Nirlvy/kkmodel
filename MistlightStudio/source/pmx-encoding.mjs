// The bundled r169 reader assumes UTF-16 even for valid UTF-8 PMX files.
// Honor the encoding byte before reading any length-prefixed strings.
export function supportPmxEncoding(source) {
  const encoding = 'metadata.encoding = dv.getUint8();';
  const reader = 'return this.getUnicodeStrings( size );';
  if (!source.includes(encoding) || !source.includes(reader))
    throw new Error('The MMDParser version has changed. Review its string reader.');
  return source.replace(encoding, encoding + `
    if (metadata.encoding > 1) throw new Error('不支持的 PMX 文本编码');
    dv.textDecoder = new TextDecoder(metadata.encoding ? 'utf-8' : 'utf-16le');`)
    .replace(reader, `
      var bytes = new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.offset, size);
      this.offset += size;
      return this.textDecoder.decode(bytes).replace(/\\0+$/, '');`);
}
