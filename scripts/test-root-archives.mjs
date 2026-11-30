import assert from 'node:assert/strict';
import { createWriteStream } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';
import { ZipArchive, TarArchive } from 'archiver';

// All input, archives and extraction output are disposable synthetic fixtures.
const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'statcompy-archive-test-'));
const files = {
  'plain.txt': Buffer.from('Synthetic archive fixture\n'),
  'nested/space name.txt': Buffer.from('Nested UTF-8: café\n'),
  'nested/తెలుగు.txt': Buffer.from('Unicode filename contents\n'),
  'binary.bin': Buffer.from([0, 255, 1, 128, 13, 10]),
  'ignore.txt': Buffer.from('Included by directory; excluded by glob\n'),
};
const verifier = String.raw`
import hashlib, json, pathlib, sys, tarfile, zipfile
archive_path, manifest_path, extract_path = map(pathlib.Path, sys.argv[1:])
expected = json.loads(manifest_path.read_text(encoding='utf-8'))
root = extract_path.resolve()
root.mkdir()
seen = {}
if zipfile.is_zipfile(archive_path):
    archive = zipfile.ZipFile(archive_path)
    entries = [(i.filename, i.is_dir(), archive.read(i) if not i.is_dir() else b'') for i in archive.infolist()]
    assert all((i.external_attr >> 16) & 0o170000 != 0o120000 for i in archive.infolist()), 'Unexpected symlink'
else:
    archive = tarfile.open(archive_path, 'r:*')
    assert all(i.isfile() or i.isdir() for i in archive.getmembers()), 'Unexpected special/link entry'
    entries = [(i.name, i.isdir(), archive.extractfile(i).read() if i.isfile() else b'') for i in archive.getmembers()]
for name, is_dir, content in entries:
    posix = pathlib.PurePosixPath(name)
    assert not posix.is_absolute() and '..' not in posix.parts and '\\' not in name and ':' not in name, name
    target = root.joinpath(*posix.parts).resolve()
    assert target.is_relative_to(root), name
    if is_dir:
        target.mkdir(parents=True, exist_ok=True)
        continue
    assert name not in seen, 'Duplicate entry: ' + name
    seen[name] = content.hex()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(content)
    assert target.read_bytes().hex() == expected.get(name), 'Extracted bytes differ: ' + name
assert seen == expected, 'Archive manifest mismatch: ' + repr(set(seen) ^ set(expected))
archive.close()
print(json.dumps({'archive': archive_path.name, 'files': len(seen), 'exact_bytes': True, 'safe_paths': True}))
`;
try {
  const input = path.join(tempRoot, 'input');
  for (const [name, content] of Object.entries(files)) {
    const dest = path.join(input, name);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }
  const expected = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [`directory/${name}`, bytes.toString('hex')]));
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith('.txt') && name !== 'ignore.txt') expected[`matched/${name}`] = bytes.toString('hex');
  }
  expected['appended.txt'] = Buffer.from('Appended text\n').toString('hex');
  expected['stream.bin'] = files['binary.bin'].toString('hex');
  expected['renamed.txt'] = files['plain.txt'].toString('hex');
  expected['escaped.txt'] = Buffer.from('Path is sanitized\n').toString('hex');
  const manifest = path.join(tempRoot, 'manifest.json');
  await writeFile(manifest, JSON.stringify(expected));
  for (const [name, archive] of [
    ['synthetic.zip', new ZipArchive({ zlib: { level: 9 } })],
    ['synthetic.tar', new TarArchive()],
    ['synthetic.tar.gz', new TarArchive({ gzip: true })],
  ]) {
    const destination = path.join(tempRoot, name);
    archive.on('warning', error => { archive.destroy(error); });
    // Register output/error handlers before finalization.
    const output = pipeline(archive, createWriteStream(destination));
    archive.append('Appended text\n', { name: 'appended.txt' });
    archive.append(Readable.from([files['binary.bin']]), { name: 'stream.bin' });
    archive.append('Path is sanitized\n', { name: '../escaped.txt' });
    archive.file(path.join(input, 'plain.txt'), { name: 'renamed.txt' });
    archive.directory(input, 'directory');
    archive.glob('**/*.txt', { cwd: input, ignore: ['ignore.txt'] }, { prefix: 'matched' });
    await Promise.all([archive.finalize(), output]);
    const result = spawnSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      ['-c', verifier, destination, manifest, path.join(tempRoot, `${name}-extracted`)], { encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr || result.stdout);
    console.log(result.stdout.trim());
  }
} finally {
  const resolved = path.resolve(tempRoot);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('statcompy-archive-test-'));
  await rm(resolved, { recursive: true, force: true });
}
