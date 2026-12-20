1、获取ollama服务列表并保存到ollama.properties文件
2、命令行运行  node proxy_server.js
3、浏览器打开 http://localhost:3000/
4、加载ollama.properties文件，系统会自动将ollama服务下的各个模型加入列表
5、点击【批量测试可用性】，测试每个模型的可用性
6、双击某个模型，启动模型代理（端口 8080）
7、通过访问 localhost:8080 及对应的模型名称来调用底层模型

如果同一个模型名称有多个ollama服务提供，可以直接在页面点击更换，前端Agent不需要更改
