# 上海电驱总成影像案例 DU-SH

打开 [DU-SH](http://127.0.0.1:4173/?demo=tesla-du) 或进入「DU 演示 → DU 影像案例」。直接入口会将 [DU-SH.zip](../public/demo/DU-SH.zip) 导入演示工作区。普通 DU 演示也能使用同一组照片，顶部下载的仍是原 DU-01 工程。

## 核对素材

[TESLARATI，2026 年 1 月 8 日](https://www.teslarati.com/tesla-giga-shanghai-celebrates-5-million-electric-drive-unit-milestone/) 报道上海超级工厂第 500 万台电驱总成下线，图片署名 Tesla China。两张原图均保留原水印和来源，未确认商业再分发授权。对外发布前须核实使用权。

- [drive.jpg 原图](https://www.teslarati.com/wp-content/uploads/2026/01/tesla-china-drive-units-1024x683.jpeg) 可见多台电驱总成及工装，中央铝壳部分被前景遮挡。绿线为人工描绘的可见区域边界，像素原点为左上角。
- [line.jpg 原图](https://www.teslarati.com/wp-content/uploads/2026/01/giga-shanghai-5-million-drive-units-1000x600.jpeg) 是工厂产线合影，仅用于说明生产环境。

照片不能证明 OP40 工序、夹具布局、动作顺序或尺寸。案例借用 OpenPLC 的 DU-01 教学 SCL，所有工艺值、控制程序和设备动作均为合成假设，与特斯拉官方控制系统无关。单视角轮廓挤出无法恢复真实深度，未进行高斯训练、碰撞、夹持力或安全验证。

## 操作与复核

1. 选「按轮廓生成三维简模」。用 504 px 的投影宽度假设 252 mm，沿深度挤出 78 mm，正面保留原图纹理。工作台只显示 PartPresent 为高时的工件，橙色为虚拟活动夹爪。生成后定位首次发出 Clamp 的扫描拍，原始配置为第 60 拍，可拖动时间条回看上料。
2. 运行正常首测。每拍 20 ms，上一拍 Clamp 驱动夹爪移动 2 mm，第 90 拍到达 60 mm，Clamped 触发，程序输出 TightenReq。第 200 拍启动气密检测。四轴终拧为 10.2、10.1、9.9、9.8 N·m。
3. 分别切换下表场景，点「运行案例」或「查看结果」。界面先用当前工位程序逐拍计算，再播放或回看。每次切换均冷启动 DU-2402，重置原有丢反馈设置和异常间隔。

| 场景 | 停止时间 | 夹具位置 | 结果 |
| --- | ---: | ---: | --- |
| normal 正常首测 | 7.60 s | 0 mm | 18 Pa，已出料 1 件 |
| jam 夹具卡死 | 4.20 s | 0 mm | 故障 22，无拧紧请求 |
| lost 到位断线 | 4.20 s | 60 mm | 故障 22，机械到位但输入为低 |
| leak 气密超限 | 6.40 s | 60 mm | TestDone 为 1，56 Pa 超过 30 Pa，故障 41，禁止放行 |
| retry 同号复测 | 7.60 s | 0 mm | 只恢复常规测量，限值仍为 30 Pa，放行完成 |

第 320 拍核对 Release。正常件在第 380 拍出料计数增加，此时放行输出已复位。报警时保留首报拍位置。复测模拟修复后的反馈，未推断真实漏点。

## 工程文件

运行 `node scripts/seed-du-case.ts` 从 DU-01.zip 、照片和视频生成工程。包内 photos/、case.json、case-scans.csv 分别为素材、轮廓与轴参数、五次逐拍记录。扭矩列单位为 0.1 N·m。PLC/FB_DUSeal.scl、OP40.json、IO.csv 继承原工程。IO.csv 的 600 ms 是原夹紧延时，影像案例改用几何阈值。DU-01.txt、events.csv、scans.csv 为原两件演示参考。另附 ev/ 目录及 ev-media.md，包含奥迪与大众生产素材、教学步骤和来源。单独导入源码只会打开程序，影像界面由项目的专用入口加载。
