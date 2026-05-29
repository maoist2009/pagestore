import fs from 'fs/promises';
import { createReadStream } from 'fs';
import path from 'path';
import crypto from 'crypto';

const inputPathArg = process.argv[2];
if (!inputPathArg) {
    console.error("\x1b[31m%s\x1b[0m", "错误: 请指定输入目录路径！");
    console.log("使用示例: node fragmenter.mjs D:\\temp\\aresnv");
    process.exit(1);
}

const inputDir = path.resolve(inputPathArg);
let dirName = path.basename(inputDir) || path.basename(path.dirname(inputDir));
const outputDir = path.resolve(`./dist_${dirName}`);

const CONFIG = {
    inputDir,
    outputDir,
    chunkSize: 20 * 1024 * 1024, // 20MB 分片
    allowedOrigin: 'https://fragdown.pages.dev'
};

async function getFileHash(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = createReadStream(filePath);
        stream.on('data', (data) => hash.update(data));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', (err) => reject(err));
    });
}

// 递归获取所有文件及其相对路径
async function getFilesRecursively(dir, baseDir = dir) {
    const dirents = await fs.readdir(dir, { withFileTypes: true });
    const files = [];
    for (const dirent of dirents) {
        const res = path.resolve(dir, dirent.name);
        if (dirent.isDirectory()) {
            files.push(...await getFilesRecursively(res, baseDir));
        } else {
            // 只排除系统隐藏文件（如 .DS_Store, .git），不排除 README
            if (dirent.name.startsWith('.')) continue; 
            files.push({
                absolutePath: res,
                relativePath: path.relative(baseDir, res).replace(/\\/g, '/') // 转换为统一的斜杠
            });
        }
    }
    return files;
}

async function processFiles() {
    try {
        await fs.access(CONFIG.inputDir);
    } catch {
        console.error(`错误: 输入目录不存在: ${CONFIG.inputDir}`);
        process.exit(1);
    }

    console.log(`正在递归扫描目录: ${CONFIG.inputDir}`);
    const allFiles = await getFilesRecursively(CONFIG.inputDir);
    console.log(`共找到 ${allFiles.length} 个文件。`);

    await fs.mkdir(CONFIG.outputDir, { recursive: true });
    
    const manifest = {
        version: "2.0",
        timestamp: Date.now(),
        generator: "Fragdown Directory Fragmenter",
        files: []
    };

    for (const fileObj of allFiles) {
        const { absolutePath, relativePath } = fileObj;
        const stats = await fs.stat(absolutePath);

        console.log(`正在处理: ${relativePath} (${(stats.size / 1024 / 1024).toFixed(2)} MB)...`);
        const totalHash = await getFileHash(absolutePath);

        const fileEntry = {
            path: relativePath,
            size: stats.size,
            hash: totalHash,
            chunks: []
        };

        const outPathInDist = path.join(CONFIG.outputDir, relativePath);
        // 创建分片输出的子目录
        await fs.mkdir(path.dirname(outPathInDist), { recursive: true });

        if (stats.size > CONFIG.chunkSize) {
            let readBytes = 0;
            let partIndex = 0;
            const buffer = await fs.readFile(absolutePath);

            while (readBytes < stats.size) {
                const chunk = buffer.subarray(readBytes, readBytes + CONFIG.chunkSize);
                const chunkRelativePath = `${relativePath}.part${partIndex}`;
                const chunkOutPath = path.join(CONFIG.outputDir, chunkRelativePath);
                
                await fs.mkdir(path.dirname(chunkOutPath), { recursive: true });
                await fs.writeFile(chunkOutPath, chunk);
                
                const chunkHash = crypto.createHash('sha256').update(chunk).digest('hex');
                fileEntry.chunks.push({ 
                    path: chunkRelativePath, 
                    hash: chunkHash, 
                    size: chunk.length 
                });

                readBytes += CONFIG.chunkSize;
                partIndex++;
            }
            console.log(`  └─ 已切分为 ${partIndex} 个分片。`);
        } else {
            // 小于阈值的文件直接复制到对应层级目录
            await fs.copyFile(absolutePath, outPathInDist);
            fileEntry.chunks.push({ 
                path: relativePath, 
                hash: totalHash, 
                size: stats.size 
            });
            console.log(`  └─ 直接复制文件。`);
        }

        manifest.files.push(fileEntry);
    }

    await fs.writeFile(
        path.join(CONFIG.outputDir, 'manifest.json'), 
        JSON.stringify(manifest, null, 2)
    );
    
    const headersContent = `/*\n  Access-Control-Allow-Origin: ${CONFIG.allowedOrigin}\n  Access-Control-Allow-Methods: GET, HEAD, OPTIONS\n  Access-Control-Allow-Headers: *`;
    await fs.writeFile(path.join(CONFIG.outputDir, '_headers'), headersContent);
    
    console.log('\n\x1b[32m%s\x1b[0m', '🎉 递归分片完成！');
    console.log(`可运行命令部署: npx wrangler pages deploy ${CONFIG.outputDir}`);
}

processFiles().catch(err => console.error(err));