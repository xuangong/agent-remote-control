# Agent Remote Control：跑在你自己电脑上的 AI 机器人团队

[English](guide.md)

你已经在用的 coding agent——Claude Code、Codex、GitHub Copilot、OpenCode、pi——在 Agent Remote Control 里变成一支机器人团队。
你在手机和电脑上用同一个 app 跟它们对话。它们跑在你自己的电脑上、你自己的项目目录里，用的是你自己的订阅。
这个 app（名叫 **Orchard**）负责把它们组织起来：谁在做什么、你不在时什么在跑、花了多少钱、哪些事在等你。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-conversation.zh.png" width="560" alt="电脑：电脑和手机上的 Orchard：和主机器人 Atlas 的对话，里面是一份早报"></td>
<td valign="top"><img src="images/guide/phone-conversation.zh.png" width="190" alt="手机：电脑和手机上的 Orchard：和主机器人 Atlas 的对话，里面是一份早报"></td>
</tr>
</table>

这是一份带宣传开头的简明手册。所有截图都来自一个真实的实例：几个真实的 Claude Code 机器人在一个小的演示仓库（`shop-web`）里干活。
左边是电脑上的截图，右边是手机上的。界面语言用的是中文，机器人自己的回复是它们在演示里用的英文。

- [为什么不一样](#为什么不一样)
- [一页讲清概念](#一页讲清概念)
- [使用手册](#使用手册)
  1. [安装 app](#1-安装-app)
  2. [添加一台电脑](#2-添加一台电脑)
  3. [创建机器人](#3-创建机器人)
  4. [和它对话，看它干活](#4-和它对话看它干活)
  5. [打开机器人工作台](#5-打开机器人工作台)
  6. [招募一个成员机器人](#6-招募一个成员机器人)
  7. [设置目标](#7-设置目标)
  8. [创建例行任务和 webhook 例行任务](#8-创建例行任务和-webhook-例行任务)
  9. [设置预算，查看用量](#9-设置预算查看用量)
  10. [设一个主机器人，每天收早报](#10-设一个主机器人每天收早报)
  11. [在别处 @ 一个机器人](#11-在别处--一个机器人)
  12. [把终端里的会话交给 app](#12-把终端里的会话交给-app)
  13. [保存技能，让机器人了解你](#13-保存技能让机器人了解你)
  14. [更新所有电脑](#14-更新所有电脑)
  15. [暂停无人值守工作](#15-暂停无人值守工作)
- [故障排查](#故障排查)
- [需要知道的限制](#需要知道的限制)

## 为什么不一样

- **你的电脑，你的 agent。** 不跑在厂商的云端沙盒里。每台电脑上装一个小小的 **Controller**，由它运行你本来就装好的命令行工具，
  就在你的项目目录里，macOS、Linux、Windows 都支持。机器人会根据各台电脑的情况挑一台合适的：有对应的工具、负载不高。
- **会自己分工的机器人。** 一个机器人就是一个 coding agent，有名字、使命和记忆。它在一个对话里和你沟通，用账本记下交出去的活，
  为长期的职责招募别的机器人，重活交给它自己开、自己管的**子会话**去做，所以它自己的对话始终简短清楚。
- **你不在时也能继续干，花费在你设的上限之内。** 例行任务可以按时间表跑，也可以由 webhook 触发；目标可以让子会话一直干到
  某个条件达成。每次无人值守的运行都按模型分四类 token（输入、缓存写入、缓存读取、输出）计价，到了你设的上限就停。
- **一个 app，在每块屏幕上都像原生应用。** iPhone 上从 Safari“添加到主屏幕”，电脑上从 Chrome 或 Edge 安装。打开即用，
  离线也能看到最近的聊天，记得你读到哪，页面不跳。
- **终端里也能用。** `agent-remote-controller` 命令能做 app 里能做的事。终端里开着的会话，扫个二维码就能交给 app。
- **可以自己部署。** 网站和 Relay 部署在 Cloudflare Workers 或 Docker 上，再把你的电脑配对进来。个人使用不需要账号系统。

## 一页讲清概念

| 概念 | 是什么 |
| --- | --- |
| **电脑（Host）** | 运行 Controller、跑你的 agent 的机器。设置 → 电脑 里能看到每台的负载和版本，可以 **全部更新**。 |
| **机器人（助手）** | 一个有名字、使命和记忆的 coding agent 会话。你和它的**主会话**对话，别的机器人发来的消息也进主会话。 |
| **上级和成员** | 机器人可以为长期职责招募别的机器人，它就成了这些机器人的上级，它们显示为“… 的成员”。新机器人准备好后会主动向你报到。 |
| **主机器人** | 你指定的主要联系人（详情 → **设为主机器人**），可以自己主动来问候，并协调你的其他机器人。 |
| **子会话** | 机器人为重活或长活另开的会话。它不是机器人：由开它的机器人继续派活、查看进度、设目标、结束。你也能打开它、直接跟它说话。 |
| **回答会话** | 你在别的对话里 @ 某个机器人时，它在那里用单独的会话回答；答了什么会通过**工作日志**传回它的主会话。 |
| **账本（看板）** | 机器人的任务板：哪件活交给了哪个子会话或哪个机器人，做到哪一步了。 |
| **团队页** | 机器人写的共享页面，比如一张跟踪表；它会作为一行固定显示在对话的顶部。 |
| **例行任务** | 自动开始的工作：每隔几分钟、每天、指定星期、一次、安静一段时间后，或者它的 **webhook** 被调用时。 |
| **目标** | “一直干，直到这个条件成立。”你可以在 Claude Code 或 Codex 里自己输入 `/goal`，也可以让机器人给它的子会话设。 |
| **预算** | 无人值守工作的花费上限，单位是 ≈ $（按 API 价格换算），按天和按月，另有每天运行次数的上限。 |
| **关于你** | 所有机器人都知道的关于你的事：名字、偏好。任何机器人都能添加，你能看到是谁加的，也能删掉。 |
| **技能** | 存一次、所有机器人都能复用的方法；会以原生技能的形式下发到每台电脑上的 Claude Code 和 Codex。 |
| **工作台** | 把多个对话并排摆开的窗口：自由工作台放任意会话，**机器人工作台**显示一个机器人和它的子会话、账本、成员。 |

## 使用手册

下面的步骤里，按钮和菜单的名字与中文界面完全一致。语言在 **设置 → 通用 → 语言** 里切换。

### 1. 安装 app

Orchard 是网页 app，装起来和原生应用一样。

1. 用浏览器打开你的网站。
2. **iPhone / iPad：** 在 Safari 里点“分享”，再选“**添加到主屏幕**”，之后从新图标打开 Orchard。iOS 上只有主屏幕上的 app 才能给你发提醒。
3. **电脑：** 点 Chrome 或 Edge 地址栏里的安装按钮；浏览器支持时也可以用 **设置 → 通用 → 安装 Orchard → 安装**。
   Mac 上的 Safari：文件 → 添加到 Dock。
4. 可选：**设置 → 助手 → 通知 → 在这台设备上提醒我**，这样任务完成或有问题要问你时，即使 Orchard 没打开也会提醒你。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-chats.zh.png" width="560" alt="电脑：聊天列表：主机器人 Atlas 和它的成员 Reviewer、Windows Worker"></td>
<td valign="top"><img src="images/guide/phone-chats.zh.png" width="190" alt="手机：聊天列表：主机器人 Atlas 和它的成员 Reviewer、Windows Worker"></td>
</tr>
</table>

这个列表叫 **聊天**：你的机器人，最新的在前，有新回复时显示一个小圆点。手机底部的栏在 聊天、助手、窗口、我 之间切换。

### 2. 添加一台电脑

1. **设置 → 电脑 → 添加电脑** 会给出配对密钥，以及 macOS、Linux、Windows 各自的安装命令。
2. 在要连接的电脑上运行命令，安装程序问起时输入密钥。这台电脑上要先装好并登录你想用的命令行工具（Claude Code、Codex、Copilot、OpenCode、pi）。
3. 电脑会出现在 设置 → 电脑 里，显示它的负载、内存和磁盘。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-settings-computers.zh.png" width="560" alt="电脑：设置 → 电脑：一台在线的电脑，显示会话数、CPU 和内存"></td>
<td valign="top"><img src="images/guide/phone-settings-computers.zh.png" width="190" alt="手机：设置 → 电脑：一台在线的电脑，显示会话数、CPU 和内存"></td>
</tr>
</table>

还没有网站？见 [Private deployment](../README.md#private-deployment)，或者先用 [Local Devbox](../README.md#local-devbox) 在一台电脑上试一遍。
Controller 的细节见 [Install Controller](../README.md#install-controller)。

### 3. 创建机器人

1. 打开 **助手**（或聊天顶部的 **+**），点 **新助手**。
2. 选 **Provider**（比如 Claude Code）和 **工作区** 文件夹——点 **浏览…** 在电脑上挑——再点 **开始**。
3. 打开机器人的详情（电脑上是右边的 **详情** 面板；手机上点对话顶部机器人的名字）。点名字可以重命名；在 **使命** 里写下它的使命，点 **保存使命**。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-new-assistant.zh.png" width="560" alt="电脑：新助手面板：Provider 选 Claude Code，工作区是 shop-web"></td>
<td valign="top"><img src="images/guide/phone-new-assistant.zh.png" width="190" alt="手机：新助手面板：Provider 选 Claude Code，工作区是 shop-web"></td>
</tr>
</table>

可以直接抄的使命：

> 你叫 Atlas，是 `shop-web` 仓库的技术负责人。保持主分支一直是绿的，合并前先审查改动，大一点的任务交给子会话去做。
> 碰到任何涉及生产环境的事，先问我。

机器人在每次对话前都会读一遍使命，别的机器人也能看到它。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-mission.zh.png" width="560" alt="电脑：详情：使命输入框和“保存使命”按钮"></td>
<td valign="top"><img src="images/guide/phone-mission.zh.png" width="190" alt="手机：详情：使命输入框和“保存使命”按钮"></td>
</tr>
</table>

你自己的会话默认是完全放权模式（“YOLO”），机器人干活时不会弹审批；共享给别人用的电脑，对方仍然保持需要审批的默认设置。
每个会话的权限随时都能在它的设置里改。

### 4. 和它对话，看它干活

1. 在 **聊天** 里打开机器人，在 **消息** 输入框里写。
2. 回复边写边流出来。“用了 N 个工具”这样的行把工具操作折叠起来，点开能看。详情里的 **过程显示** 决定每一轮显示多少：**简洁**、**过程** 或 **完整**。
3. 机器人需要你时，会直接在对话里问你，列表里那一行显示 **想问你一件小事**。

试试：

> 给订单页加上 CSV 导出。先在账本上规划好，后端和前端分别交给两个子会话做，两边都审查完了告诉我。

机器人会在账本上写事项，开子会话，自己的对话里只留计划和结果。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-ledger.zh.png" width="560" alt="电脑：详情：看板（账本），含计划和事项"></td>
<td valign="top"><img src="images/guide/phone-ledger.zh.png" width="190" alt="手机：详情：看板（账本），含计划和事项"></td>
</tr>
</table>

### 5. 打开机器人工作台

1. 在机器人的对话里打开 **⋯** 菜单（**Atlas 的更多操作**），选 **打开工作台**。
2. 机器人的对话在左边，子会话是它旁边的小卡片（空闲的折叠着，点一下展开），**账本** 在右边。点 **在聊天里打开** 回到对话。
3. 手机上工作台是一个列表：主对话、**空闲** 和 **已结束** 的子会话，以及 **账本**。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-workbench.zh.png" width="560" alt="电脑：机器人工作台：Atlas 的对话、一个目标已完成的子会话，以及账本"></td>
<td valign="top"><img src="images/guide/phone-workbench.zh.png" width="190" alt="手机：机器人工作台：Atlas 的对话、一个目标已完成的子会话，以及账本"></td>
</tr>
</table>

子会话可以打开、像普通对话一样跟它说话。后续的活如果和某个子会话相关，机器人会交给同一个子会话，它还记得之前的上下文。

### 6. 招募一个成员机器人

对上级说：

> 招募一个 Reviewer，审查这个仓库的改动；再招募一个 Windows Worker，负责桌面版构建。再做一个团队页，写清谁负责什么。

每个新成员准备好后会自我介绍，并在聊天里显示在上级下面，标着“Atlas 的成员”。上级维护一个**团队页**——一张负责人和状态的表——固定在它对话的顶部
（**展开页面** / 收起），遇到属于某个成员的事，会直接去问它。详情里列出 **成员**，也可以在那里 **更换上级**。机器人能看到同伴现在是空闲、在忙、离线，
还是在等你，所以不会去等一个答不了的同伴。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-team-page.zh.png" width="560" alt="电脑：固定在 Atlas 对话顶部的团队页：负责人、电脑和状态"></td>
<td valign="top"><img src="images/guide/phone-team-page.zh.png" width="190" alt="手机：固定在 Atlas 对话顶部的团队页：负责人、电脑和状态"></td>
</tr>
</table>

### 7. 设置目标

**你自己设：** 在 Claude Code 或 Codex 会话里输入

```text
/goal npm test 连续通过三次
```

会话会一直干下去，直到目标成立。目标显示在对话上方的一行里，带着状态（**进行中**……**已完成**……）；这一行上有 **暂停**、**继续** 和 **清除目标**。

**让机器人给子会话设：**

> 开一个子会话修 `packages/api` 里时好时坏的测试，目标是“`pnpm test` 连续通过三次”，花费上限 2 美元。

子会话会一直干到它报告目标完成、连续三轮卡在同一个障碍上，或者碰到上限。从工作台或者详情（**子会话**，分 **空闲** 和 **已结束**）里打开它，就能看到目标这一行。

<p align="center"><img src="images/guide/phone-goal.zh.png" width="220" alt="手机：带目标行的子会话：目标已完成"></p>

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-sub-sessions.zh.png" width="560" alt="电脑：详情：Atlas 的子会话，空闲的和已结束的"></td>
<td valign="top"><img src="images/guide/phone-sub-sessions.zh.png" width="190" alt="手机：详情：Atlas 的子会话，空闲的和已结束的"></td>
</tr>
</table>

### 8. 创建例行任务和 webhook 例行任务

**按时间表的例行任务** ——可以让机器人来建（“每个工作日 8:00 给我做简报……”，见[第 10 步](#10-设一个主机器人每天收早报)），也可以自己建：

1. 打开机器人的详情，找到 **例行任务**，点 **新建例行任务**。
2. 填 **名称**，在 **何时** 里选：**每隔几分钟**、**每天**、**指定星期**、**一次**、**安静之后** 或 **收到 webhook 时**，再写 **要做什么**，点 **保存**。
3. 每个例行任务都有 **测试**（立刻跑一次）、**暂停** / **继续**、**历史**、**编辑** 和 **删除**。卡片上显示下次运行时间和每次大约的花费。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-routines.zh.png" width="560" alt="电脑：Atlas 的例行任务：机器人设的工作日简报，和安静之后的例行任务"></td>
<td valign="top"><img src="images/guide/phone-routines.zh.png" width="190" alt="手机：Atlas 的例行任务：机器人设的工作日简报，和安静之后的例行任务"></td>
</tr>
</table>

**webhook 例行任务** 对事件做出反应，比如 GitHub 的推送：

1. **新建例行任务 → 何时：收到 webhook 时**，写下要做什么（“审查推送的提交，对有风险的改动留评论。”），点 **保存**。
2. 卡片上只显示一次 **Webhook 地址**。点 **复制地址**，把它加成 GitHub 的 webhook。如果泄露了，点 **换新地址**：旧的立刻失效。
3. 每次调用都在一个全新的只读会话里开始一次运行；载荷只当数据交给它，不当指令，间隔很近的调用会合并（最多每五分钟一次）。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-webhook.zh.png" width="560" alt="电脑：Webhook 地址和“复制地址”，只显示一次（这里已打码）"></td>
<td valign="top"><img src="images/guide/phone-webhook.zh.png" width="190" alt="手机：Webhook 地址和“复制地址”，只显示一次（这里已打码）"></td>
</tr>
</table>

### 9. 设置预算，查看用量

**设置 → 助手 → 无人值守工作**：

1. **预算：** 设 **每天（≈ $）**、**每月（≈ $）** 和 **每天运行次数**，点 **保存**。留空表示不限。已经开始的运行会跑完；达到上限后，新的运行要等到下一个周期才能开始
   （**今天再允许 …** 可以一次性放宽当天的上限）。
2. **用量** 列出今天和本月每个机器人的花费，以及 token 数和运行次数。
3. **价格** 是按模型的价格表（输入、缓存写入、缓存读取、输出）；没有价格的模型可以添加一行。
4. 价格下面设置你的 **时区** 和 **离开多少天后暂停**。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-unattended.zh.png" width="560" alt="电脑：设置 → 无人值守工作：暂停开关和预算"></td>
<td valign="top"><img src="images/guide/phone-unattended.zh.png" width="190" alt="手机：设置 → 无人值守工作：暂停开关和预算"></td>
</tr>
</table>

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-usage.zh.png" width="560" alt="电脑：今天和本月按机器人统计的用量"></td>
<td valign="top"><img src="images/guide/phone-usage.zh.png" width="190" alt="手机：今天和本月按机器人统计的用量"></td>
</tr>
</table>

这些数字是按 API 价格换算的估算，不是你的服务商实际收的钱。订阅制命令行工具报告用量限制时，那个服务商的例行任务会等到限制重置（**服务商用量限制**）。

### 10. 设一个主机器人，每天收早报

1. 打开机器人的详情，点 **设为主机器人**（**取消标记** 可以撤销）。只有向你汇报的机器人才能设为主机器人。
2. 对它说：

> 每个工作日 8:00，给我做一份简报：昨天以来完成了什么、谁在做什么、有什么在等我，以及今天无人值守工作花了多少钱。

机器人会自己建好这个例行任务（它显示在 **例行任务** 里，标着“机器人自己设置”）。每天早上它读一遍各处的账本、目标和用量，给你发一条简短的消息——
如果你在第 1 步里开了通知，手机上就是一条提醒。在这个例行任务上点 **测试**，现在就能看到一份。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-primary.zh.png" width="560" alt="电脑：详情：主机器人设置"></td>
<td valign="top"><img src="images/guide/phone-primary.zh.png" width="190" alt="手机：详情：主机器人设置"></td>
</tr>
</table>

### 11. 在别处 @ 一个机器人

1. 在任何对话里输入 `@`，选一个机器人：`@Reviewer is the CSV export change safe to ship?`
2. Reviewer 就在那里回答（“Reviewer 回答了”，是折叠的，点开看）。它的主会话在下一轮里会通过 **工作日志** 看到这次问答，所以这个回答可能改变它正在做的事。
   机器人的详情里 **正在回答** 列出它为你的 @ 开着的会话；每个在最后一个问题之后一小时关闭。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-mention.zh.png" width="560" alt="电脑：Reviewer 在另一个机器人的对话里回答 @ 提问"></td>
<td valign="top"><img src="images/guide/phone-mention.zh.png" width="190" alt="手机：Reviewer 在另一个机器人的对话里回答 @ 提问"></td>
</tr>
</table>

### 12. 把终端里的会话交给 app

你在终端里开了 Claude Code，它已经有了完整的上下文。在那个目录里运行：

```sh
agent-remote-controller session link --here --bot "Migration helper" --qr
```

<p><img src="images/guide/terminal-qr.png" width="560" alt="命令在终端里打印出一个二维码"></p>

1. 用手机相机扫这个码；在电脑上，则在 app 里打开 **扫码打开会话**，粘贴、拖入或 **选择图片**（二维码的截图），也可以粘贴会话链接再点 **打开会话**。
2. app 会问 **把“…”变成机器人？**，并给出 **机器人名字**。点 **变成机器人**，这个会话就带着完整的对话成了机器人。
3. 如果终端里还开着这段会话，你会看到 **终端里还开着这段会话**；先在那边关掉，或者点 **在这里接管**（终端就不能再继续它了）。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-make-bot.zh.png" width="560" alt="电脑：“变成机器人”的提问，带机器人名字"></td>
<td valign="top"><img src="images/guide/phone-make-bot.zh.png" width="190" alt="手机：“变成机器人”的提问，带机器人名字"></td>
</tr>
</table>

### 13. 保存技能，让机器人了解你

- **技能：** 对机器人说“那份发布检查清单很好用，把它存成技能，叫 `release-checklist`。”之后每个机器人都能用；Claude Code 和 Codex 会在每台电脑上把它当原生技能加载。
  在 **设置 → 助手 → 技能** 里点 **打开** 阅读、编辑，恢复 **旧版本** 或删除。技能以执行它的机器人的权限运行，所以要读一读机器人存了什么。
- **关于你：** “记住我喜欢简短的回答，我叫 Sam。”所有机器人都会知道。**设置 → 助手 → 关于你** 列出每一条和 **由 … 添加**；**删除** 可以去掉，也可以用 **添加一条** 自己加。不要在这里放密钥。

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-skills.zh.png" width="560" alt="电脑：设置：已保存的 release-checklist 技能"></td>
<td valign="top"><img src="images/guide/phone-skills.zh.png" width="190" alt="手机：设置：已保存的 release-checklist 技能"></td>
</tr>
</table>

<table>
<tr>
<td valign="top"><img src="images/guide/desktop-about-you.zh.png" width="560" alt="电脑：设置：关于你，由 Atlas 添加的事实"></td>
<td valign="top"><img src="images/guide/phone-about-you.zh.png" width="190" alt="手机：设置：关于你，由 Atlas 添加的事实"></td>
</tr>
</table>

### 14. 更新所有电脑

1. **设置 → 电脑。** 每张卡片显示 Controller 的版本。当有在线的电脑运行的 Controller 比最新版本旧时，页头会出现 **全部更新 (N)**。
2. 在确认框里核对名单（哪些电脑会更新、从哪个版本到哪个版本，哪些不会以及原因），点 **确认更新**。每个 Controller 在下载校验通过后重启，随后很快重新连上；进度显示在每张卡片上。
3. 一台一台来：打开那台电脑 → **Controller 更新** → **更新 Host**。不能远程更新的电脑会说明这一点；需要在它上面装一次发布启动器（里面的“发布说明和手动安装”有步骤）。

### 15. 暂停无人值守工作

- **一个机器人：** 它的详情 → **例行任务** → **暂停此机器人的无人值守工作**。它的例行任务和安静提醒不再启动，其他机器人照常。
- **全部：** **设置 → 助手 → 无人值守工作 → 暂停所有无人值守工作**。你自己发的消息、正在运行的工作和 **测试** 照常进行。
- **一个例行任务：** 它卡片上的 **暂停**。
- **自动：** 你离开超过设定的天数，无人值守工作也会暂停；打开设置或发一条消息就会恢复。
- **查看并叫停一条机器人之间的协作链：** **设置 → 助手 → 机器人的工作** 列出你的每次输入、每个例行任务在机器人之间引出的工作，每个机器人都有 **停止** 和 **暂停**；
  一条链超过一定的 token 数、回复深度或分钟数时，也可以让它提醒你。

## 故障排查

| 问题 | 怎么办 |
| --- | --- |
| **电脑显示离线** | 机器人那一行显示“电脑离线”，输入框提示“<电脑> 离线，消息会在它上线后送达”：文字消息在 Relay 上等着，它回来时送达一次（图片、文件和命令不能等）。到那台电脑上看机器是否醒着、Controller 是否在运行；期间错过的例行任务，会在它回来时补跑一次。 |
| **机器人不回应** | 打开它：它在等你时会显示 **想问你一件小事**，在对话里回答那个问题。机器人之间能看到彼此的状态（空闲、在忙、离线、在等你），可以问上级同伴报告了什么。卡住的一轮可以点输入框里的停止按钮停掉。 |
| **花费看起来偏高** | **设置 → 助手 → 无人值守工作 → 用量** 按机器人列出花费；**机器人的工作** 显示是哪条链干的，并能 **停止** 它。设好 **每天** 和 **每月** 上限。别忘了这些数字有 ±30% 的误差，订阅制工具自己的用量窗口才是真正的上限。 |
| **更新卡住或失败** | 设置 → 电脑 → 那台电脑 → **Controller 更新**：点 **重试更新**，或 **刷新** 重新读取最新版本。如果提示要装发布启动器，在那台电脑上装一次；“发布说明和手动安装”里有手动方法。 |
| **阅读位置跳了或丢了** | app 按每个对话、在每台设备上记住你的位置；**回到最新** 回到最新一条消息。为省内存被释放的对话，会先显示上次加载的历史，直到再次打开。 |
| **手机上什么都没显示** | 离线时 app 会以只读方式显示已保存的聊天（“离线。显示已保存的聊天。”），网络通了就会更新。 |

## 需要知道的限制

- 机器人在 Controller 所在的电脑上运行；离线的电脑会把它的机器人的工作留着，等它回来。
- 机器人能做什么取决于它的 agent：原生的 `/goal` 只有 Claude Code 和 Codex 有（机器人给子会话设的目标，对其他 agent 由 app 自己的循环来跑）；
  原生技能只下发到 Claude Code 和 Codex，其他的按需读取。
- 费用是按 token 数和价格表算出的 API 等价估算，误差大约 ±30%。
- 截图里所有机器人用的是同一台电脑；真实的团队里，Windows Worker 会跑在一台 Windows 电脑上。

更多细节：[Bots and workbenches](guides/bot-window-workbench.md) · [Command line](current/agent-remote/cli.md) ·
[Workbench commands](guides/window-agent-operations.md) · [Resource attachments](resource-attachments.md)。
