# 电动汽车生产影像与单轴调试练习

启动工作台后打开 [影像工程](http://127.0.0.1:4173/?demo=tesla-du)，从顶部「工位影像」切换。原特斯拉上海工位保留为默认项。也可以先打开默认托盘工位的「虚拟调试 → 影像建模」，用同一批照片和视频练习框选。切换时会重置当前独立仿真，不覆盖工作台里的程序。

## 建议走两条流程

1. [奥迪杰尔 PPE 电驱装配](http://127.0.0.1:4173/?demo=ev)。点开第一张图核对壳体轮廓，第二张图只说明机器人翻转工序。选「按轮廓生成三维简模」，再点「运行案例」。将照片中 372 px 宽的壳体投影假定为 252 mm，挤出 78 mm。换成上海照片后，壳体和支架高度改变，PLC 记录应保持一致。两者共用教学用的 OP40 单轴夹具和五组输入条件。正常时第 90 拍到位并请求拧紧。将「夹具卡死」和「到位断线」分别运行到报警，均报 22，夹具分别停在 0 和 60 mm。
2. [大众茨维考总装与检查](http://127.0.0.1:4173/?demo=ev&media=zwickau-inspection.webm)。先播放，再暂停并拖动左侧选帧条。观察同一片段中的多次切镜，试着在左侧框选部件。也可改选[总装输送照片](http://127.0.0.1:4173/?demo=ev&media=zwickau-assembly.jpg)，框住车身下的橙色载具。练习时填框宽 80 mm、厚度 30 mm，再选「生成 3D 模型 → 运行一轮」。对比正常和「丢失 Clamped」时的几何到位及 PLC 输入。这里用载具图像演示平移，执行的是工作台当前功能块，未还原大众的输送控制。

原片只有局部视角或经过剪辑，没有可核实的标尺、PLC 时钟或传感器点表。内置视频支持选帧和建模，仅本地固定机位视频提供两帧测速。图像只能提供纹理及可见轮廓。演示尺寸、背面、行程、扭矩、气密参数和工序关联均为假设。不能用这组素材验收定位精度、碰撞或安全功能。

## 资料索引

工程包的 ev/ 目录包含下列 4 张照片和 3 个无声短片。视频以原片起点为零，保留片段内的镜头顺序，转为 960 × 540 WebM。照片来自厂商媒体库，保留下载的 JPEG。大众两张照片只标注工厂，不将照片或片中每辆车认定为 ID.5。奥迪照片和视频也不作同一机位的多视角输入。

| 文件 | 画面与来源 | 原片时间 |
| --- | --- | --- |
| gyor-drive.jpg | [电驱装配 A235949](https://uploads.audi.com/system/production/media/120748/images/6c7b0bdf0ba37f679075d5fb3075d81b964c2ed7/A235949_web_960.jpg?1699351478) | 照片 |
| gyor-robot.jpg | [机器人翻转 PPE 电驱总成 A235948](https://uploads.audi.com/system/production/media/120747/images/255156d7d224c66d37e6d57face719eaf4457250/A235948_web_960.jpg?1699285767) | 照片 |
| gyor-motor.webm | [Q6 e-tron 电驱生产 6900](https://www.audi.com/en/videos/video/audi-q6-e-tron-electric-drive-systems-production-at-gyor-site-footage-6900) | 4.00–11.60 s |
| zwickau-body.jpg | [车身与机械臂 DB2026FA00031](https://www.volkswagen-newsroom.com/en/images/detail/automotive-plant-zwickau-88498) | 照片 |
| zwickau-assembly.jpg | [整车总装 DB2026FA00017](https://www.volkswagen-newsroom.com/en/images/detail/automotive-plant-zwickau-88484) | 照片 |
| zwickau-robots.webm | [ID.5 投产专题 V2022NR0019](https://www.volkswagen-newsroom.com/en/videos-and-footage/volkswagen-zwickau-id-5-in-series-production-transformation-to-100-e-plant-completed-6007)，设备转运与机器人 | 13.08–16.92 s |
| zwickau-inspection.webm | 同一专题，总装与灯光检查 | 51.00–53.20 s |

奥迪素材 © AUDI AG，另见[杰尔 PPE 电机投产说明](https://www.audi.com/en/media-releases/audi-begins-production-of-electric-motors-for-the-ppe-in-gyor-15690)。大众素材 © Volkswagen AG。厂商素材保留原权利，媒体库的免费编辑用途说明不等同于软件再分发或商业授权。这里用于对照画面与分析工艺，公开分发或商用前须按来源条款核实许可。项目源码许可不覆盖这些素材。
